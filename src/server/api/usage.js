// Analytics, activity, CSV export.
import { HttpError, send } from '../http.js';
import { UsageCtx, evaluateUser } from '../policy.js';
import { microsToUsd } from '../../shared/money.js';
import { dayKey, windowRange } from '../../shared/windows.js';
import { audit, limitParam, iso, json } from './util.js';

export const ACTIVITY_TYPES = ['block', 'warn', 'pause', 'resume', 'enroll', 'revoke', 'model_denied', 'runaway', 'alert_failed'];
const TOK = 'input_tokens + output_tokens + cache_read_tokens + cache_creation_tokens';

function csvCell(v) {
  if (v == null) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csvRow = (cells) => cells.map(csvCell).join(',') + '\n';

function dateParam(v, name) {
  if (v == null || v === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new HttpError(400, 'bad_request', `${name} must be YYYY-MM-DD`);
  return v;
}

export function activityOut(a) {
  return { id: a.id, ts: iso(a.ts), type: a.type, user_id: a.user_id, user_name: a.user_name ?? null, message: a.message, details: json(a.details, {}) };
}

export default function register(r, ctx) {
  const { db } = ctx;
  const tz = () => db.settings().timezone || 'UTC';
  /** local date -> UTC ms of its midnight in org tz */
  const dayStartMs = (d) => {
    const [y, m, dd] = d.split('-').map(Number);
    return windowRange('day', new Date(Date.UTC(y, m - 1, dd, 12)), tz()).start.getTime();
  };

  r.get('/api/overview', () => {
    const uctx = new UsageCtx(db);
    const now = Date.now();
    const dayStart = uctx.windows.day.start.getTime();
    const users = db.all('SELECT u.*, t.name AS team_name, t.allowed_models AS team_models FROM users u LEFT JOIN teams t ON t.id = u.team_id');
    const near = [];
    for (const u of users) {
      const ev = evaluateUser(uctx, u);
      const b = ev.budgets.find((x) => x.state !== 'ok');
      if (b) near.push({ user_id: u.id, name: u.name, budget: b });
    }
    near.sort((a, b) => (b.budget.state === 'block') - (a.budget.state === 'block') || b.budget.pct - a.budget.pct);
    const burn = db.get('SELECT COALESCE(SUM(usd_micros),0) AS m FROM requests WHERE ts >= ?', now - 3600_000).m;
    return {
      estimated: true, timezone: uctx.tz,
      totals: uctx.usageFor({ org: true }),
      burn_rate_usd_per_hour: microsToUsd(burn),
      active_users_today: db.get('SELECT COUNT(DISTINCT user_id) AS n FROM requests WHERE ts >= ?', dayStart).n,
      active_sessions_1h: db.get('SELECT COUNT(DISTINCT session_id) AS n FROM requests WHERE ts >= ? AND session_id IS NOT NULL', now - 3600_000).n,
      near_limit: near.slice(0, 10),
      paused: users.filter((u) => u.status === 'paused').map((u) => ({ user_id: u.id, name: u.name })),
      top_users_today: db.all(`SELECT r.user_id, u.name, SUM(usd_micros) AS m, SUM(${TOK}) AS tokens, COUNT(*) AS requests
        FROM requests r JOIN users u ON u.id = r.user_id WHERE ts >= ? GROUP BY r.user_id ORDER BY m DESC LIMIT 10`, dayStart)
        .map((x) => ({ user_id: x.user_id, name: x.name, usd: microsToUsd(x.m), tokens: x.tokens, requests: x.requests })),
      by_model_today: db.all(`SELECT model, SUM(usd_micros) AS m, SUM(${TOK}) AS tokens, COUNT(*) AS requests, SUM(price_source = 'unknown') AS unknown FROM requests WHERE ts >= ? GROUP BY model ORDER BY m DESC`, dayStart)
        .map((x) => ({ model: x.model, usd: microsToUsd(x.m), tokens: x.tokens, requests: x.requests, unknown_price: x.unknown > 0 })),
      recent_activity: db.all('SELECT a.*, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 20').map(activityOut),
    };
  });

  r.get('/api/usage/timeseries', (req, res, { query }) => {
    const bucket = query.bucket === 'hour' ? 'hour' : 'day';
    const days = Math.min(Math.max(Number(query.days) || 30, 1), bucket === 'hour' ? 7 : 366);
    const group = ['model', 'user', 'none'].includes(query.group) ? query.group : 'none';
    const z = tz();
    const since = bucket === 'day'
      ? windowRange('day', new Date(Date.now() - (days - 1) * 86400_000), z).start.getTime()
      : Date.now() - days * 86400_000;
    const where = ['r.ts >= ?']; const params = [since];
    if (query.user_id) { where.push('r.user_id = ?'); params.push(Number(query.user_id)); }
    if (query.team_id) { where.push('u.team_id = ?'); params.push(Number(query.team_id)); }
    const keyCol = group === 'model' ? 'r.model' : group === 'user' ? 'u.name' : "''";
    const idCol = group === 'user' ? 'r.user_id' : 'NULL'; // two developers can share a name
    // Aggregate per 15 min in SQL, then fold into org-local days/hours in JS. Every real UTC offset is a multiple
    // of 15 min, so a bucket never straddles local midnight (half-hour zones like Asia/Kolkata stay exact).
    const rows = db.all(`SELECT (r.ts / 900000) AS h, ${keyCol} AS k, ${idCol} AS uid, SUM(r.usd_micros) AS m, SUM(r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_creation_tokens) AS tokens, COUNT(*) AS requests
      FROM requests r JOIN users u ON u.id = r.user_id WHERE ${where.join(' AND ')} GROUP BY h, k, uid ORDER BY h`, ...params);
    const map = new Map();
    for (const x of rows) {
      const t = bucket === 'hour' ? new Date(Math.floor(x.h / 4) * 3600_000).toISOString() : dayKey(new Date(x.h * 900_000), z);
      const key = `${t}|${x.uid ?? x.k ?? ''}`;
      const p = map.get(key) || { t, key: group === 'none' ? null : (x.k ?? 'unknown'), user_id: x.uid, m: 0, tokens: 0, requests: 0 };
      p.m += x.m; p.tokens += x.tokens; p.requests += x.requests;
      map.set(key, p);
    }
    return { bucket, points: [...map.values()].map((p) => ({ t: p.t, key: p.key, ...(group === 'user' && { user_id: p.user_id }), usd: microsToUsd(p.m), tokens: p.tokens, requests: p.requests })) };
  });

  // Deprecated (12 Dec 2026): Claude Code metrics (lines of code, commits, PRs) came from OpenTelemetry, which Pacegate
  // no longer uses. Kept so older dashboards keep working; always empty.
  r.get('/api/usage/extras', () => ({ items: [], deprecated: true }));

  r.get('/api/sessions', (req, res, { query }) => {
    const limit = limitParam(query.limit);
    const before = query.before ? Date.parse(query.before) : Number.MAX_SAFE_INTEGER;
    const where = ['s.last_at < ?']; const params = [Number.isNaN(before) ? Number.MAX_SAFE_INTEGER : before];
    if (query.user_id) { where.push('s.user_id = ?'); params.push(Number(query.user_id)); }
    const rows = db.all(`SELECT s.*, u.name AS user_name,
      (SELECT COALESCE(SUM(usd_micros),0) FROM requests r WHERE r.session_id = s.id) AS m,
      (SELECT COALESCE(SUM(${TOK}),0) FROM requests r WHERE r.session_id = s.id) AS tokens,
      (SELECT COUNT(*) FROM requests r WHERE r.session_id = s.id) AS requests,
      (SELECT GROUP_CONCAT(DISTINCT model) FROM requests r WHERE r.session_id = s.id) AS models
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE ${where.join(' AND ')} ORDER BY s.last_at DESC LIMIT ?`, ...params, limit + 1);
    const items = rows.slice(0, limit).map((s) => ({
      id: s.id, user_id: s.user_id, user_name: s.user_name, device_id: s.device_id, project: s.project,
      first_at: iso(s.first_at), last_at: iso(s.last_at), usd: microsToUsd(s.m), tokens: s.tokens, requests: s.requests,
      models: s.models ? s.models.split(',') : (s.last_model ? [s.last_model] : []),
    }));
    return { items, next_before: rows.length > limit ? items[items.length - 1].last_at : null };
  });

  r.get('/api/requests', (req, res, { query }) => {
    const limit = limitParam(query.limit);
    const where = ['r.id < ?']; const params = [Number(query.before) || Number.MAX_SAFE_INTEGER];
    if (query.user_id) { where.push('r.user_id = ?'); params.push(Number(query.user_id)); }
    if (query.session_id) { where.push('r.session_id = ?'); params.push(String(query.session_id)); }
    const rows = db.all(`SELECT r.*, u.name AS user_name FROM requests r JOIN users u ON u.id = r.user_id WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT ?`, ...params, limit + 1);
    const items = rows.slice(0, limit).map((x) => ({
      id: x.id, ts: iso(x.ts), event_ts: iso(x.event_ts), user_id: x.user_id, user_name: x.user_name, session_id: x.session_id, model: x.model, usd: microsToUsd(x.usd_micros),
      input_tokens: x.input_tokens, output_tokens: x.output_tokens, cache_read_tokens: x.cache_read_tokens, cache_creation_tokens: x.cache_creation_tokens,
      cache_creation_1h_tokens: x.cache_creation_1h_tokens, web_search_requests: x.web_search_requests,
      duration_ms: x.duration_ms, query_source: x.query_source, price_source: x.price_source,
    }));
    return { items, next_before: rows.length > limit ? items[items.length - 1].id : null };
  });

  r.get('/api/activity', (req, res, { query }) => {
    const limit = limitParam(query.limit);
    const where = ['a.id < ?']; const params = [Number(query.before) || Number.MAX_SAFE_INTEGER];
    if (query.user_id) { where.push('a.user_id = ?'); params.push(Number(query.user_id)); }
    if (query.types) {
      const types = [...new Set(String(query.types).split(',').map((t) => t.trim()).filter(Boolean))];
      const bad = types.filter((t) => !ACTIVITY_TYPES.includes(t));
      if (bad.length || !types.length) throw new HttpError(400, 'bad_request', `types must be a comma-separated list of: ${ACTIVITY_TYPES.join(', ')}`);
      where.push(`a.type IN (${types.map(() => '?').join(',')})`); params.push(...types);
    }
    const rows = db.all(`SELECT a.*, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ?`, ...params, limit + 1);
    const items = rows.slice(0, limit).map(activityOut);
    return { items, next_before: rows.length > limit ? items[items.length - 1].id : null };
  });

  // ---------- CSV ----------
  const csvHeaders = (name) => ({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` });
  const range = (query) => {
    const from = dateParam(query.from, 'from'); const to = dateParam(query.to, 'to');
    const fromMs = from ? dayStartMs(from) : 0;
    // end = start of the day after `to`, in org tz
    const toMs = to ? windowRange('day', new Date(dayStartMs(to) + 3600_000), tz()).end.getTime() : Number.MAX_SAFE_INTEGER;
    return { fromMs, toMs };
  };

  r.get('/api/export/requests.csv', (req, res, { admin, query }) => {
    const { fromMs, toMs } = range(query);
    const params = [fromMs, toMs]; let extra = '';
    if (query.user_id) { extra = ' AND r.user_id = ?'; params.push(Number(query.user_id)); }
    audit(ctx, req, admin, 'export.requests', null, { from: query.from || null, to: query.to || null, user_id: query.user_id || null });
    let out = csvRow(['ts', 'user', 'email', 'team', 'session_id', 'model', 'estimated_usd', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_creation_tokens', 'duration_ms']);
    for (const x of db.all(`SELECT r.*, u.name, u.email, t.name AS team FROM requests r JOIN users u ON u.id = r.user_id LEFT JOIN teams t ON t.id = u.team_id
      WHERE r.ts >= ? AND r.ts < ?${extra} ORDER BY r.ts LIMIT 1000000`, ...params)) {
      out += csvRow([iso(x.ts), x.name, x.email, x.team, x.session_id, x.model, microsToUsd(x.usd_micros).toFixed(6), x.input_tokens, x.output_tokens, x.cache_read_tokens, x.cache_creation_tokens, x.duration_ms]);
    }
    send(res, 200, out, csvHeaders('pacegate-requests.csv'));
  });

  r.get('/api/export/daily.csv', (req, res, { admin, query }) => {
    const { fromMs, toMs } = range(query);
    const z = tz();
    audit(ctx, req, admin, 'export.daily', null, { from: query.from || null, to: query.to || null });
    const rows = db.all(`SELECT (r.ts / 900000) AS h, r.user_id, u.name, u.email, t.name AS team, SUM(r.usd_micros) AS m, SUM(r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_creation_tokens) AS tokens, COUNT(*) AS requests
      FROM requests r JOIN users u ON u.id = r.user_id LEFT JOIN teams t ON t.id = u.team_id WHERE r.ts >= ? AND r.ts < ? GROUP BY h, r.user_id ORDER BY h`, fromMs, toMs);
    const map = new Map();
    for (const x of rows) {
      const day = dayKey(new Date(x.h * 900_000), z);
      const k = `${day}|${x.user_id}`; // not the name: two developers can share one
      const p = map.get(k) || { day, name: x.name, email: x.email, team: x.team, m: 0, tokens: 0, requests: 0 };
      p.m += x.m; p.tokens += x.tokens; p.requests += x.requests; map.set(k, p);
    }
    let out = csvRow(['day', 'user', 'email', 'team', 'estimated_usd', 'tokens', 'requests']);
    for (const p of map.values()) out += csvRow([p.day, p.name, p.email, p.team, microsToUsd(p.m).toFixed(6), p.tokens, p.requests]);
    send(res, 200, out, csvHeaders('pacegate-daily.csv'));
  });

  r.get('/api/export/audit.csv', (req, res, { admin }) => {
    audit(ctx, req, admin, 'export.audit');
    let out = csvRow(['ts', 'admin', 'action', 'target', 'details', 'ip']);
    for (const a of db.all('SELECT * FROM audit ORDER BY id')) out += csvRow([iso(a.ts), a.admin_username, a.action, a.target, a.details, a.ip]);
    send(res, 200, out, csvHeaders('pacegate-audit.csv'));
  });

}
