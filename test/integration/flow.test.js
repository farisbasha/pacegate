import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startApp, client, adminClient, enrolledUser, usageRecord, postUsage, tmp, fixtureText, FIXTURE_SESSION } from '../helpers.js';
import { recordsFromText, dedupRecords } from '../../src/cli/usage.js';

let app, admin;
before(async () => { app = await startApp(); admin = await adminClient(app); });
after(async () => { await app.close(); });

const decide = async (token, body) => {
  const r = await fetch(`${app.url}/api/v1/decide`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
};

test('enroll codes are single-use, hashed, and expire', async () => {
  const u = await admin.post('/api/users', { name: 'Codes', email: 'codes@example.com' });
  const c = await admin.post(`/api/users/${u.json.id}/enroll-codes`);
  assert.equal(c.status, 201);
  assert.match(c.json.code, /^PG-[0-9A-Z]{4}(-[0-9A-Z]{4}){5}-[0-9A-Z]{2}$/);
  assert.match(c.json.commands.mac, /^sudo npx -y pacegate@2 enroll http:\/\/127\.0\.0\.1:\d+ PG-/);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM enroll_codes WHERE code_hash LIKE ?', `%${c.json.code}%`).n, 0, 'stored hashed');
  const enroll = (code) => fetch(`${app.url}/api/v1/enroll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, device: { hostname: 'h' } }) });
  const ok = await enroll(c.json.code.toLowerCase()); // case-insensitive
  assert.equal(ok.status, 201);
  const body = await ok.json();
  assert.match(body.device_token, /^pgd_/);
  assert.equal((await enroll(c.json.code)).status, 400, 'single use');
  const c2 = await admin.post(`/api/users/${u.json.id}/enroll-codes`);
  app.db.run("UPDATE enroll_codes SET expires_at = '2000-01-01T00:00:00Z' WHERE id = (SELECT MAX(id) FROM enroll_codes)");
  assert.equal((await enroll(c2.json.code)).status, 400, 'expired');
  const devs = await admin.get(`/api/devices?user_id=${u.json.id}`);
  assert.equal(devs.json.items.length, 1);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM devices WHERE token_hash = ?', body.device_token).n, 0, 'token stored hashed');
});

test('real Claude Code 2.1.346 transcripts (main, subagent, compaction): records match Claude Code\'s own cost-state, metadata only, de-duplicated', async () => {
  const d = await enrolledUser(app, admin, { name: 'Fixture' });
  const [main, sub, calls] = fixtureText();
  assert.deepEqual([main, sub, calls].map((x) => recordsFromText(x).length), [5, 1, 2], 'one line per content block: msg_fake_4 has two');
  const records = dedupRecords([main, sub, calls].flatMap((x) => recordsFromText(x)));
  assert.equal(records.length, 7);
  const payload = JSON.stringify(records);
  assert.doesNotMatch(payload, /SECRET-PROMPT-TEXT|acme-repo|echo|CRITICAL/, 'no prompt text, tool input or paths');
  let r = await postUsage(app, d.token, records);
  assert.deepEqual(r.json, { accepted: 7, updated: 0, duplicates: 0, skipped: 0 });
  r = await postUsage(app, d.token, records);
  assert.equal(r.json.duplicates, 7, 'retry / second reader is de-duplicated');
  // Oracle: the last cost-state line Claude Code itself wrote (session totals, incl. the /compact calls).
  const cost = main.trim().split('\n').map((l) => JSON.parse(l)).filter((o) => o.type === 'cost-state').pop();
  const mu = cost.modelUsage['claude-sonnet-4-6'];
  const sum = app.db.get(`SELECT SUM(input_tokens) i, SUM(output_tokens) o, SUM(cache_read_tokens) cr, SUM(cache_creation_tokens) cw,
    SUM(cache_creation_1h_tokens) cw1h, SUM(usd_micros) m, COUNT(*) n FROM requests WHERE user_id = ?`, d.userId);
  assert.deepEqual([sum.i, sum.o, sum.cr, sum.cw, sum.cw1h], [mu.inputTokens, mu.outputTokens, mu.cacheReadInputTokens, mu.cacheCreationInputTokens, mu.cacheCreationEphemeral1hInputTokens]);
  assert.ok(Math.abs(sum.m - cost.totalCostUSD * 1e6) <= sum.n, 'built-in Sonnet 4.6 prices reproduce Claude Code\'s estimate (5m and 1h cache writes priced apart; rounding is per request)');
  const rows = app.db.all('SELECT * FROM requests WHERE user_id = ? ORDER BY id', d.userId);
  assert.ok(rows.every((x) => x.price_source === 'builtin' && x.model === 'claude-sonnet-4-6' && x.session_id === FIXTURE_SESSION));
  assert.deepEqual(rows.map((x) => `${x.request_id}:${x.query_source}`).sort(), ['msg_fake_4_bash:main', 'msg_fake_5_agent:main', 'msg_fake_6_final:main',
    'msg_fake_7_sub:subagent', 'msg_fake_8_final:main', 'req_fake_1:compact', 'req_fake_2:compact']);
  assert.equal(app.db.get('SELECT last_model FROM sessions WHERE id = ?', FIXTURE_SESSION).last_model, 'claude-sonnet-4-6');
  const dump = JSON.stringify(app.db.all('SELECT * FROM requests')) + JSON.stringify(app.db.all('SELECT * FROM sessions'));
  assert.doesNotMatch(dump, /SECRET|acme-repo/);
  const dev = (await admin.get(`/api/devices?user_id=${d.userId}`)).json.items[0];
  assert.ok(dev.last_usage_at && dev.last_telemetry_at === dev.last_usage_at);
});

test('usage endpoint: auth, validation, partial counts update, unknown and custom pricing', async () => {
  const d = await enrolledUser(app, admin, { name: 'Edge' });
  assert.equal((await postUsage(app, 'pgd_' + 'x'.repeat(40), [usageRecord()])).status, 401);
  assert.equal((await postUsage(app, d.token, { nope: 1 })).status, 400);
  assert.equal((await postUsage(app, d.token, '{bad')).status, 400);
  assert.equal((await postUsage(app, d.token, Array.from({ length: 1001 }, () => usageRecord()))).status, 413);
  let r = await postUsage(app, d.token, [{ id: 'x' }, { model: 'm' }, 'junk', usageRecord({ input: 0, cost: 0 }), usageRecord({ cost: 0.5, id: 'msg_part', output: 1 })]);
  assert.deepEqual(r.json, { accepted: 1, updated: 0, duplicates: 0, skipped: 4 });
  // the same message seen again with higher counts (read while still being written) updates the row
  r = await postUsage(app, d.token, [usageRecord({ cost: 0.5, id: 'msg_part', output: 200 })]);
  assert.equal(r.json.updated, 1);
  const row = app.db.get("SELECT * FROM requests WHERE request_id = 'msg_part'");
  assert.equal(row.output_tokens, 200);
  assert.equal(row.usd_micros, 500_000 + 200 * 5);
  // unknown model: counted, flagged, priced at the most expensive known rate
  await postUsage(app, d.token, [{ id: 'msg_unk', model: 'claude-nova-9', input_tokens: 1_000_000, output_tokens: 0 }]);
  const unk = app.db.get("SELECT * FROM requests WHERE request_id = 'msg_unk'");
  assert.equal(unk.price_source, 'unknown');
  assert.equal(unk.usd_micros, 15_000_000);
  const reqs = await admin.get(`/api/requests?user_id=${d.userId}`);
  assert.equal(reqs.json.items.find((x) => x.model === 'claude-nova-9').price_source, 'unknown');
  const u = await admin.get(`/api/users/${d.userId}`);
  assert.equal(u.json.by_model.find((x) => x.model === 'claude-nova-9').unknown_price, true);
  // custom pricing wins (longest matching key)
  await admin.patch('/api/settings', { pricing: { opus: { input: 100 }, 'opus-4-7': { input: 7, cache_write_1h: 9 } } });
  await postUsage(app, d.token, [{ id: 'msg_cus', model: 'claude-opus-4-7', input_tokens: 1_000_000, cache_creation_tokens: 1_000_000, cache_creation_1h_tokens: 1_000_000 }]);
  const cus = app.db.get("SELECT * FROM requests WHERE request_id = 'msg_cus'");
  assert.equal(cus.price_source, 'custom');
  assert.equal(cus.usd_micros, 16_000_000);
  await admin.patch('/api/settings', { pricing: null });
  const pr = await admin.get('/api/pricing');
  assert.equal(pr.json.models['opus-4.7'].output, 25);
  assert.equal(pr.json.unknown_model.output, 75);
  assert.deepEqual((await admin.get('/api/usage/extras')).json.items, [], 'deprecated, always empty');
});

test('decide: allow -> warn -> block, pause, tool decisions, model rules', async () => {
  const d = await enrolledUser(app, admin, { name: 'Budgeted', budget: { metric: 'usd', period: 'day', limit: 10 } });
  let r = await decide(d.token, { event: 'prompt', session_id: 's1' });
  assert.equal(r.json.decision, 'allow');
  assert.equal(r.json.fail_mode, 'open');
  assert.match(r.json.statusline, /\$0\.00 \/ \$10\.00 today/);
  await postUsage(app, d.token, usageRecord({ cost: 8.5, session: 's1' }));
  r = await decide(d.token, { event: 'prompt', session_id: 's1' });
  assert.equal(r.json.decision, 'warn');
  assert.match(r.json.reason, /85% of your \$10\.00\/day used/);
  assert.equal(r.json.tool_decision, 'allow');
  await postUsage(app, d.token, usageRecord({ cost: 2, session: 's1' }));
  r = await decide(d.token, { event: 'prompt', session_id: 's1' });
  assert.equal(r.json.decision, 'block');
  assert.match(r.json.reason, /Daily budget reached .*\$10\.50 \/ \$10\.00 estimated\. Resets/);
  assert.equal(r.json.tool_decision, 'block');
  const acts = (await admin.get(`/api/activity?user_id=${d.userId}`)).json.items.map((a) => a.type);
  assert.ok(acts.includes('warn') && acts.includes('block'), acts.join());
  assert.equal(acts.filter((t) => t === 'block').length, 1, 'block alert fires once per window');

  // soft budget never blocks
  const b = (await admin.get('/api/budgets')).json.items.find((x) => x.subject_id === d.userId);
  await admin.patch(`/api/budgets/${b.id}`, { hard: false });
  r = await decide(d.token, { event: 'prompt' });
  assert.equal(r.json.decision, 'warn');
  await admin.patch(`/api/budgets/${b.id}`, { hard: true, limit: 1000 });

  // pause
  await admin.post(`/api/users/${d.userId}/pause`, { message: 'Back Monday' });
  r = await decide(d.token, { event: 'tool', session_id: 's1', tool_name: 'Bash' }); // unknown keys (old pre-release hooks) are ignored
  assert.equal(r.status, 200);
  assert.equal(r.json.tool_decision, 'block');
  assert.match(r.json.tool_reason, /Message: Back Monday\. Stop and tell the user\.$/, 'admin text without a period gets one');
  await admin.post(`/api/users/${d.userId}/pause`, { message: 'Back Monday!' });
  r = await decide(d.token, { event: 'tool', session_id: 's1' });
  assert.match(r.json.tool_reason, /Message: Back Monday! Stop and tell the user\.$/, 'existing end mark is kept, no double punctuation');
  r = await decide(d.token, { event: 'prompt' });
  assert.equal(r.json.decision, 'block'); assert.equal(r.json.status, 'paused');
  await admin.post(`/api/users/${d.userId}/resume`);

  // model rules: team rule inherited, user rule overrides
  const team = await admin.post('/api/teams', { name: 'Interns', allowed_models: ['sonnet', 'haiku'] });
  await admin.patch(`/api/users/${d.userId}`, { team_id: team.json.id });
  r = await decide(d.token, { event: 'model_switch', to_model: 'claude-opus-4-7' });
  assert.equal(r.json.decision, 'block');
  assert.match(r.json.reason, /not allowed/);
  r = await decide(d.token, { event: 'model_switch', to_model: 'claude-haiku-4-5' });
  assert.equal(r.json.decision, 'allow');
  // session model learned from usage reports (s1 used haiku): allowed; opus session blocked on prompt and tools
  await postUsage(app, d.token, usageRecord({ cost: 0.01, session: 's-opus', model: 'claude-opus-4-7' }));
  r = await decide(d.token, { event: 'prompt', session_id: 's-opus' });
  assert.equal(r.json.decision, 'block');
  r = await decide(d.token, { event: 'tool', session_id: 's-opus' });
  assert.equal(r.json.tool_decision, 'block');
  r = await decide(d.token, { event: 'prompt', session_id: 's1' });
  assert.equal(r.json.decision, 'allow');
  await admin.patch(`/api/users/${d.userId}`, { allowed_models: ['opus'] });
  r = await decide(d.token, { event: 'prompt', session_id: 's-opus' });
  assert.equal(r.json.decision, 'allow', 'user rule overrides team rule');
  const u = await admin.get(`/api/users/${d.userId}`);
  assert.deepEqual(u.json.effective_models, ['opus']);
  assert.equal(u.json.by_model.length, 2);

  // validation on decide
  assert.equal((await decide(d.token, { event: 'nope' })).status, 400);
  assert.equal((await decide('pgd_unknown_token_value_1234567890', { event: 'prompt' })).status, 401);
});

test('team pooled vs per-member budgets, org budgets, token budgets', async () => {
  const t = await admin.post('/api/teams', { name: 'Pool' });
  const a = await enrolledUser(app, admin, { name: 'PoolA', team_id: t.json.id });
  const b = await enrolledUser(app, admin, { name: 'PoolB', team_id: t.json.id });
  await admin.post('/api/budgets', { scope: 'team', subject_id: t.json.id, per_member: false, metric: 'usd', period: 'week', limit: 10 });
  await postUsage(app, a.token, usageRecord({ cost: 6 }));
  await postUsage(app, b.token, usageRecord({ cost: 5 }));
  assert.equal((await decide(a.token, { event: 'prompt' })).json.decision, 'block', 'pooled: 11 > 10');
  assert.equal((await decide(b.token, { event: 'prompt' })).json.decision, 'block');
  const tb = (await admin.get('/api/budgets')).json.items.find((x) => x.scope === 'team' && x.subject_id === t.json.id);
  await admin.patch(`/api/budgets/${tb.id}`, { per_member: true });
  assert.equal((await decide(a.token, { event: 'prompt' })).json.decision, 'allow', 'per member: 6 < 10 (warn at 80% not reached)');
  await admin.del(`/api/budgets/${tb.id}`);
  const ob = await admin.post('/api/budgets', { scope: 'org', metric: 'tokens', period: 'month', limit: 1000, per_member: true });
  assert.equal(ob.status, 201);
  assert.equal((await decide(a.token, { event: 'prompt' })).json.decision, 'block', 'tokens 1100 > 1000');
  assert.match((await decide(a.token, { event: 'prompt' })).json.reason, /Monthly budget reached \(Organization/);
  await admin.del(`/api/budgets/${ob.json.id}`);
  assert.equal((await admin.post('/api/budgets', { scope: 'team', metric: 'usd', period: 'day', limit: 1 })).status, 400, 'subject required');
  assert.equal((await admin.post('/api/budgets', { scope: 'user', subject_id: 99999, metric: 'usd', period: 'day', limit: 1 })).status, 404);
});

test('overview, users list, timeseries, sessions, requests, CSV export, audit', async () => {
  const near = await enrolledUser(app, admin, { name: 'Near', budget: { metric: 'usd', period: 'day', limit: 1 } });
  await postUsage(app, near.token, usageRecord({ cost: 0.9 }));
  const ov = await admin.get('/api/overview');
  assert.equal(ov.status, 200);
  assert.equal(ov.json.estimated, true);
  assert.ok(ov.json.totals.day.usd > 0);
  assert.ok(ov.json.burn_rate_usd_per_hour > 0);
  assert.ok(ov.json.near_limit.some((n) => n.name === 'Near' && n.budget.state === 'warn'));
  const users = await admin.get('/api/users');
  assert.ok(users.json.items.every((u) => ['ok', 'warn', 'block', 'paused'].includes(u.state)));
  const ts = await admin.get('/api/usage/timeseries?days=7&group=model');
  assert.ok(ts.json.points.length >= 1);
  assert.match(ts.json.points[0].t, /^\d{4}-\d{2}-\d{2}$/);
  const hours = await admin.get('/api/usage/timeseries?days=1&bucket=hour');
  assert.match(hours.json.points[0].t, /T\d{2}:00:00/);
  const sessions = await admin.get('/api/sessions?limit=2');
  assert.equal(sessions.json.items.length, 2);
  assert.ok(sessions.json.next_before);
  const reqs = await admin.get('/api/requests?limit=3');
  assert.equal(reqs.json.items.length, 3);
  const more = await admin.get(`/api/requests?limit=3&before=${reqs.json.next_before}`);
  assert.ok(more.json.items[0].id < reqs.json.items[2].id + 1);
  const csv = await admin.get('/api/export/requests.csv');
  assert.equal(csv.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.match(csv.text, /^ts,user,email,team,session_id,model,estimated_usd/);
  assert.ok(csv.text.split('\n').length > 3);
  const daily = await admin.get('/api/export/daily.csv?from=2020-01-01&to=2099-12-31');
  assert.match(daily.text, /^day,user,email,team,estimated_usd,tokens,requests\n\d{4}-/);
  assert.equal((await admin.get('/api/export/daily.csv?from=yesterday')).status, 400);
  const audit = await admin.get('/api/audit?limit=500');
  const actions = audit.json.items.map((a) => a.action);
  for (const a of ['setup.complete', 'user.create', 'budget.create', 'user.pause', 'export.requests']) assert.ok(actions.includes(a), a);
});

test('daily.csv keeps developers with the same name apart', async () => {
  const k = await startApp();
  try {
    const a = await adminClient(k);
    const alex = async (team, email) => (await enrolledUser(k, a, { name: 'Alex Kim', email, team_id: (await a.post('/api/teams', { name: team })).json.id })).userId;
    const platform = await alex('Platform', 'alex.kim@acme.test');
    const mobile = await alex('Mobile'); // no email on record: the cell stays empty
    const ins = (userId, ts, usd, tokens) => k.db.run('INSERT INTO requests(ts, user_id, usd_micros, input_tokens) VALUES (?,?,?,?)', Date.parse(ts), userId, usd * 1e6, tokens);
    ins(platform, '2026-10-05T09:00:00Z', 4, 400);
    ins(mobile, '2026-10-05T09:05:00Z', 5, 500);
    ins(platform, '2026-10-05T16:00:00Z', 5, 500); // later the same day: still one row
    ins(mobile, '2026-10-06T09:00:00Z', 1, 100);
    const csv = await a.get('/api/export/daily.csv');
    assert.deepEqual(csv.text.trim().split('\n').sort(), [
      '2026-10-05,Alex Kim,,Mobile,5.000000,500,1',
      '2026-10-05,Alex Kim,alex.kim@acme.test,Platform,9.000000,900,2',
      '2026-10-06,Alex Kim,,Mobile,1.000000,100,1',
      'day,user,email,team,estimated_usd,tokens,requests',
    ]);
  } finally { await k.close(); }
});

test('timeseries by user keeps developers with the same name apart', async () => {
  const k = await startApp();
  try {
    const a = await adminClient(k);
    const one = (await enrolledUser(k, a, { name: 'Alex Kim' })).userId;
    const two = (await enrolledUser(k, a, { name: 'Alex Kim' })).userId;
    const now = Date.now();
    const ins = (userId, ts, usd) => k.db.run('INSERT INTO requests(ts, user_id, usd_micros, input_tokens) VALUES (?,?,?,?)', ts, userId, usd * 1e6, usd * 100);
    ins(one, now, 4); ins(one, now, 5); ins(two, now, 5);
    const points = async (q) => (await a.get(`/api/usage/timeseries?days=2&${q}`)).json.points.map(({ t, ...p }) => p);
    for (const bucket of ['day', 'hour']) {
      assert.deepEqual((await points(`group=user&bucket=${bucket}`)).sort((x, y) => x.user_id - y.user_id), [
        { key: 'Alex Kim', user_id: one, usd: 9, tokens: 900, requests: 2 },
        { key: 'Alex Kim', user_id: two, usd: 5, tokens: 500, requests: 1 },
      ], bucket);
    }
    // the other groupings still add everybody up and have no user_id
    assert.deepEqual(await points('group=none'), [{ key: null, usd: 14, tokens: 1400, requests: 3 }]);
    assert.deepEqual(await points('group=model'), [{ key: 'unknown', usd: 14, tokens: 1400, requests: 3 }]);
  } finally { await k.close(); }
});

test('timeseries puts usage on the org-local day in a half-hour timezone', async () => {
  const k = await startApp();
  try {
    const a = await adminClient(k, 'Asia/Kolkata');
    const d = await enrolledUser(k, a, { name: 'Kol' });
    const { windowRange, dayKey } = await import('../../src/shared/windows.js');
    const yStart = windowRange('day', new Date(), 'Asia/Kolkata').start.getTime() - 86400_000; // yesterday 00:00 IST
    const ins = (ts, m) => k.db.run('INSERT INTO requests(ts, user_id, device_id, usd_micros) VALUES (?,?,?,?)', ts, d.userId, d.deviceId, m);
    ins(yStart - 15 * 60_000, 1_000_000); // 23:45 IST the day before yesterday
    ins(yStart + 5 * 60_000, 2_000_000);  // 00:05 IST yesterday
    const ts = await a.get('/api/usage/timeseries?days=7');
    const byDay = Object.fromEntries(ts.json.points.map((p) => [p.t, p.usd]));
    assert.equal(byDay[dayKey(new Date(yStart - 15 * 60_000), 'Asia/Kolkata')], 1);
    assert.equal(byDay[dayKey(new Date(yStart + 5 * 60_000), 'Asia/Kolkata')], 2);
    const csv = await a.get('/api/export/daily.csv');
    assert.match(csv.text, new RegExp(`${dayKey(new Date(yStart - 15 * 60_000), 'Asia/Kolkata')},Kol,,,1\\.000000`));
  } finally { await k.close(); }
});

test('CSV cells are protected against formula injection', async () => {
  const d = await enrolledUser(app, admin, { name: '=HYPERLINK("http://evil")' });
  await postUsage(app, d.token, usageRecord({ cost: 0.01 }));
  const csv = await admin.get('/api/export/requests.csv');
  assert.match(csv.text, /"'=HYPERLINK\(""http:\/\/evil""\)"/);
});

test('DSAR delete erases user data; revoked device is rejected', async () => {
  const d = await enrolledUser(app, admin, { name: 'Leaver' });
  await postUsage(app, d.token, usageRecord({ cost: 1 }));
  const dev = (await admin.get(`/api/devices?user_id=${d.userId}`)).json.items[0];
  assert.equal((await admin.del(`/api/devices/${dev.id}`)).status, 204);
  assert.equal((await postUsage(app, d.token, usageRecord())).status, 401);
  assert.equal((await decide(d.token, { event: 'prompt' })).status, 401);
  assert.equal((await admin.del(`/api/users/${d.userId}`)).status, 204);
  for (const t of ['requests', 'sessions', 'devices', 'activity']) assert.equal(app.db.get(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id = ?`, d.userId).n, 0, t);
  assert.ok(app.db.get("SELECT 1 AS x FROM audit WHERE action = 'user.delete' AND target = 'Leaver'"));
});

test('settings validation and webhooks (slack + json) with dedup', async () => {
  const hits = [];
  const { createServer } = await import('node:http');
  const hook = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { hits.push({ url: req.url, body: JSON.parse(b) }); res.end('ok'); }); });
  await new Promise((r) => hook.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${hook.address().port}`;
  try {
    assert.equal((await admin.patch('/api/settings', { timezone: 'Nope' })).status, 400);
    assert.equal((await admin.patch('/api/settings', { retention_days: 1 })).status, 400);
    assert.equal((await admin.patch('/api/settings', { alerts: { webhooks: [{ url: 'ftp://x' }] } })).status, 400);
    assert.equal((await admin.patch('/api/settings', { pricing: { opus: { input: -1 } } })).status, 400);
    const s = await admin.patch('/api/settings', { alerts: { webhooks: [{ url: `${base}/slack`, kind: 'slack' }, { url: `${base}/json`, kind: 'json', events: ['block'] }], runaway_usd: 3, runaway_minutes: 30 } });
    assert.equal(s.status, 200);
    assert.equal(s.json.alerts.webhooks.length, 2);
    const t = await admin.post('/api/alerts/test', { webhook_id: s.json.alerts.webhooks[0].id });
    assert.equal(t.json.ok, true);
    const d = await enrolledUser(app, admin, { name: 'Alerty', budget: { metric: 'usd', period: 'day', limit: 2 } });
    await postUsage(app, d.token, usageRecord({ cost: 1.7, session: 'run-1' }));
    await postUsage(app, d.token, usageRecord({ cost: 1.5, session: 'run-1' }));
    await postUsage(app, d.token, usageRecord({ cost: 0.1, session: 'run-1' }));
    await app.alerts.drain();
    const slack = hits.filter((h) => h.url === '/slack').map((h) => h.body.text);
    const json = hits.filter((h) => h.url === '/json').map((h) => h.body);
    assert.ok(slack.some((x) => /Alerty is at 85%/.test(x)), slack.join('|'));
    assert.ok(slack.some((x) => /Alerty reached 100%/.test(x)));
    assert.ok(slack.some((x) => /Session spent \$3\.\d+ \(estimated\)/.test(x)), 'runaway');
    assert.equal(slack.filter((x) => /reached 100%/.test(x)).length, 1, 'dedup');
    assert.deepEqual(json.map((j) => j.event), ['block']);
    assert.equal(json[0].budget.state, 'block');
  } finally { hook.close(); await admin.patch('/api/settings', { alerts: { webhooks: [] } }); }
});

test('SSE live feed requires admin and streams request events', async () => {
  assert.equal((await fetch(`${app.url}/api/live`)).status, 401);
  const ac = new AbortController();
  const res = await fetch(`${app.url}/api/live`, { headers: { Cookie: admin.cookie() }, signal: ac.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = res.body.getReader();
  const d = await enrolledUser(app, admin, { name: 'Live' });
  await postUsage(app, d.token, usageRecord({ cost: 0.25, model: 'claude-haiku-4-5' }));
  let text = '';
  const deadline = Date.now() + 3000;
  while (!text.includes('event: request') && Date.now() < deadline) {
    const { value } = await reader.read();
    text += new TextDecoder().decode(value);
  }
  ac.abort();
  assert.match(text, /event: hello/);
  const m = /event: request\ndata: (.*)\n/.exec(text);
  assert.ok(m, text);
  const ev = JSON.parse(m[1]);
  assert.equal(ev.user_name, 'Live'); assert.equal(ev.usd, 0.25); assert.equal(ev.model, 'claude-haiku-4-5'); assert.equal(ev.price_source, 'builtin');
});

test('healthz, metrics auth, static placeholder and dashboard serving', async () => {
  const h = await fetch(`${app.url}/healthz`);
  assert.equal(h.status, 200);
  assert.equal((await h.json()).ok, true);
  assert.equal((await fetch(`${app.url}/metrics`)).status, 401);
  const m = await admin.get('/metrics');
  assert.match(m.text, /pacegate_usage_usd\{user="Budgeted"/);
  for (const p of ['/', '/users/3', '/setup']) {
    const r = await fetch(app.url + p);
    assert.equal(r.status, 200, p);
    assert.match(await r.text(), /Pacegate/);
  }
  const t = tmp();
  try {
    mkdirSync(join(t.dir, 'assets'));
    writeFileSync(join(t.dir, 'index.html'), '<!doctype html><title>dash</title>');
    writeFileSync(join(t.dir, 'assets', 'app.js'), 'console.log(1)');
    const a2 = await startApp({ distDir: t.dir, metricsToken: 'mtok' });
    try {
      assert.equal(await (await fetch(`${a2.url}/users/7`)).text(), '<!doctype html><title>dash</title>');
      const js = await fetch(`${a2.url}/assets/app.js`);
      assert.match(js.headers.get('content-type'), /javascript/);
      assert.match(js.headers.get('cache-control'), /immutable/);
      assert.equal((await fetch(`${a2.url}/assets/missing.js`)).status, 404);
      assert.equal((await fetch(`${a2.url}/%2e%2e/%2e%2e/etc/passwd`)).status, 200, 'traversal falls back to index');
      assert.equal(await (await fetch(`${a2.url}/%2e%2e/%2e%2e/etc/passwd`)).text(), '<!doctype html><title>dash</title>');
      assert.equal((await fetch(`${a2.url}/metrics`, { headers: { Authorization: 'Bearer mtok' } })).status, 200);
      assert.equal((await fetch(`${a2.url}/`, { method: 'POST' })).status, 405);
    } finally { await a2.close(); }
  } finally { t.cleanup(); }
});

test('retention removes old rows', async () => {
  const { runRetention } = await import('../../src/server/retention.js');
  const d = await enrolledUser(app, admin, { name: 'Old' });
  app.db.run('INSERT INTO requests(ts, user_id, device_id, usd_micros) VALUES (?,?,?,?)', Date.now() - 200 * 86400_000, d.userId, d.deviceId, 5);
  const before = app.db.get('SELECT COUNT(*) AS n FROM requests WHERE user_id = ?', d.userId).n;
  const r = runRetention(app);
  assert.ok(r.requests >= 1);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM requests WHERE user_id = ?', d.userId).n, before - 1);
});
