// Claude Code hook handler. Must be fast and must never hang:
// - total server budget 1.5 s (incl. connect), stdin read capped
// - every server reply shape handled (2xx JSON, 4xx JSON, 5xx, HTML, timeout, refused)
// - fail open by default; fail closed when the org/device is in strict ("closed") mode
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { configPath, cacheDir } from './paths.js';
import { request } from './client.js';
import { transcriptPaths, spawnFlush, maybeSpawnFlush } from './usage.js';

const SERVER_BUDGET_MS = 1500;
const TOOL_CACHE_FRESH_MS = 20_000;     // PreToolUse uses the cached decision when younger than this
const CLOSED_GRACE_MS = 5 * 60_000;     // fail-closed: a recent "allow" from the server still counts while it is unreachable

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function loadConfig(path = configPath()) {
  try {
    const cfg = JSON.parse(readFileSync(path, 'utf8'));
    return isRecord(cfg) ? cfg : null;
  } catch { return null; }
}

export function readCache() {
  try {
    const cache = JSON.parse(readFileSync(join(cacheDir(), 'state.json'), 'utf8'));
    return isRecord(cache) ? cache : {};
  } catch { return {}; }
}

export function writeCache(state) {
  try {
    const dir = cacheDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `state.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, join(dir, 'state.json'));
  } catch { /* cache is best effort */ }
}

function readStdin(maxMs = 1000) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve({});
    const chunks = []; let done = false;
    const end = () => {
      if (done) return; done = true; clearTimeout(t);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve({}); }
    };
    const t = setTimeout(end, maxMs);
    process.stdin.on('data', (c) => { if (chunks.length < 2000) chunks.push(c); });
    process.stdin.on('end', end);
    process.stdin.on('error', end);
  });
}

const out = (obj) => { if (obj) process.stdout.write(JSON.stringify(obj)); };

/** Map a hook kind + decision to Claude Code's hook output JSON. */
export function render(kind, decision, reason) {
  if (kind === 'prompt') {
    if (decision === 'block') return { decision: 'block', reason };
    if (decision === 'warn') return { systemMessage: reason };
    return null;
  }
  if (kind === 'tool') {
    if (decision === 'block') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
    return null;
  }
  if (kind === 'model-switch') {
    if (decision === 'block') return { hookSpecificOutput: { hookEventName: 'PreModelSwitch', permissionDecision: 'deny', permissionDecisionReason: reason } };
    return null;
  }
  if (kind === 'session-start') {
    return reason ? { systemMessage: reason } : null;
  }
  return null;
}

export function toolVerdict(res) {
  if (res && res.tool_decision === 'block') return { decision: 'block', reason: res.tool_reason || res.reason || 'Pacegate: blocked' };
  return { decision: 'allow', reason: '' };
}

const EVENT = { prompt: 'prompt', tool: 'tool', 'model-switch': 'model_switch', 'session-start': 'session_start' };

function validResponse(j) {
  return j && typeof j === 'object' && ['allow', 'warn', 'block'].includes(j.decision);
}

/**
 * Ask the server. Returns {kind:'ok', res} | {kind:'revoked', message} | {kind:'down', error}
 */
async function ask(cfg, body) {
  const r = await request('POST', `${cfg.server_url}/api/v1/decide`, { token: cfg.device_token, body, timeoutMs: SERVER_BUDGET_MS });
  if (r.ok && validResponse(r.json)) return { kind: 'ok', res: r.json };
  if (r.status === 401 || r.status === 403) {
    return { kind: 'revoked', message: (r.json && r.json.message) || 'This device is not enrolled anymore' };
  }
  return { kind: 'down', error: r.error || `HTTP ${r.status}` };
}

function failMode(cfg, cache) {
  if (cfg.strict) return 'closed';
  return cache.decision?.fail_mode || cfg.fail_mode || 'open';
}

/** Decision when the server could not be asked. */
export function fallback(kind, cfg, cache, why, now = Date.now()) {
  const mode = failMode(cfg, cache);
  const last = cache.decision;
  const age = cache.fetched_at ? now - cache.fetched_at : Infinity;
  if (last && last.decision === 'block' && age < CLOSED_GRACE_MS && kind !== 'session-start') {
    return { decision: 'block', reason: last.reason || 'Pacegate: blocked (last known decision; server unreachable).' };
  }
  if (mode === 'closed') {
    if (last && last.decision !== 'block' && age < CLOSED_GRACE_MS) return { decision: last.decision === 'warn' ? 'warn' : 'allow', reason: last.decision === 'warn' ? last.reason : '' };
    if (kind === 'session-start') return { decision: 'allow', reason: `Pacegate: cannot reach ${cfg.server_url} (${why}). Prompts are blocked until it is reachable (strict mode).` };
    return { decision: 'block', reason: `Pacegate: cannot reach your usage server (${why}) and this machine is in strict mode, so Claude Code is blocked. Check your network or ask your admin. Run \`pacegate doctor\` (or \`npx -y pacegate@2 doctor\`) for details.` };
  }
  return { decision: 'allow', reason: '' };
}

function rememberSessionModel(cache, sessionId, model) {
  if (!sessionId || !model) return;
  cache.sessions = cache.sessions || {};
  cache.sessions[sessionId] = { model, ts: Date.now() };
  const ids = Object.keys(cache.sessions);
  if (ids.length > 50) {
    ids.sort((a, b) => cache.sessions[a].ts - cache.sessions[b].ts).slice(0, ids.length - 50).forEach((k) => delete cache.sessions[k]);
  }
}

export async function runHook(kind) {
  if (kind === 'usage') return runUsageHook();
  if (!EVENT[kind]) { process.exitCode = 0; return; }
  const input = await readStdin();
  const cfg = loadConfig();
  if (!cfg || !cfg.server_url || !cfg.device_token) return; // not enrolled: never interfere
  // Metering mid-turn: report usage already in the transcript (detached, throttled) before Stop.
  if (kind === 'prompt' || kind === 'tool') maybeSpawnFlush(input);
  const cache = readCache();
  const sessionId = typeof input.session_id === 'string' ? input.session_id : null;

  // Session model bookkeeping (UserPromptSubmit has no model field).
  if (kind === 'session-start' && typeof input.model === 'string') rememberSessionModel(cache, sessionId, input.model);
  const model = kind === 'model-switch' ? null : (cache.sessions?.[sessionId]?.model || null);
  const toModel = kind === 'model-switch' ? (input.to_model || input.requested_model || null) : null;

  // PreToolUse hot path: use a fresh cached decision without network.
  if (kind === 'tool' && cache.decision && cache.fetched_at && cache.decision_session === sessionId && Date.now() - cache.fetched_at < TOOL_CACHE_FRESH_MS) {
    const t = toolVerdict(cache.decision);
    out(render('tool', t.decision, t.reason));
    return;
  }

  const body = { event: EVENT[kind], session_id: sessionId, model: kind === 'session-start' ? (input.model || null) : model, to_model: toModel };
  // Project collection follows the org setting from the server's last reply (decide/me carry collect_project), so turning it
  // on or off in the dashboard takes effect without re-enrolling. The usage worker reads the same cached flag.
  if (cache.decision?.collect_project && typeof input.cwd === 'string') body.project = input.cwd.split(/[\\/]/).filter(Boolean).pop() || null;
  const r = await ask(cfg, body);

  let decision, reason;
  if (r.kind === 'ok') {
    decision = r.res.decision; reason = r.res.reason || '';
    if (kind !== 'model-switch') { cache.decision = r.res; cache.fetched_at = Date.now(); cache.decision_session = sessionId; }
    cache.server_ok_at = Date.now();
    if (kind === 'model-switch' && decision !== 'block') rememberSessionModel(cache, sessionId, toModel);
    if (kind === 'session-start') {
      // Show the monitoring notice once per notice text, plus any warn/block state.
      const notice = r.res.notice || cfg.notice;
      const parts = [];
      if (notice && cache.notice_shown !== notice) { parts.push(notice); cache.notice_shown = notice; }
      if (decision !== 'allow' && reason) parts.push(reason);
      reason = parts.join('\n');
      decision = 'allow';
    }
  } else if (r.kind === 'revoked') {
    const closed = failMode(cfg, cache) === 'closed';
    decision = closed && kind !== 'session-start' ? 'block' : 'allow';
    reason = `Pacegate: ${r.message}. Ask your admin to re-enroll this machine${closed ? '' : ' (usage limits are not enforced until then)'}.`;
    if (!closed && kind !== 'session-start') reason = '';
    cache.decision = null;
  } else {
    ({ decision, reason } = fallback(kind, cfg, cache, r.error));
  }
  writeCache(cache);
  // Tool calls: only pauses and hard budgets stop a running turn; model rules are enforced on prompts/switches.
  if (kind === 'tool' && r.kind === 'ok') ({ decision, reason } = toolVerdict(r.res));
  out(render(kind, decision, reason));
}

/**
 * Stop / SubagentStop / PreCompact / SessionEnd: hand the transcript paths to a detached flush worker and exit.
 * Prints nothing (a Stop hook's output could otherwise keep Claude going) and never fails.
 */
export async function runUsageHook() {
  const input = await readStdin();
  const cfg = loadConfig();
  if (!cfg || !cfg.server_url || !cfg.device_token) return;
  const paths = transcriptPaths(input);
  if (paths.length) spawnFlush(paths);
}

/** `pacegate refresh`: background cache refresh used by the status line. */
export async function runRefresh() {
  const cfg = loadConfig();
  if (!cfg) return;
  const r = await request('GET', `${cfg.server_url}/api/v1/me`, { token: cfg.device_token, timeoutMs: 5000 });
  const cache = readCache();
  if (r.ok && validResponse(r.json)) { cache.decision = r.json; cache.fetched_at = Date.now(); cache.server_ok_at = Date.now(); }
  cache.refresh_started_at = 0;
  writeCache(cache);
}

export function spawnRefresh() {
  try {
    const bin = fileURLToPath(new URL('../../bin/pacegate.js', import.meta.url));
    const c = spawn(process.execPath, [bin, 'refresh'], { detached: true, stdio: 'ignore', windowsHide: true });
    c.unref();
  } catch { /* ignore */ }
}
