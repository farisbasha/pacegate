import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { createApp } from '../src/server/app.js';
import { BUILTIN_PRICES, modelKey } from '../src/shared/pricing.js';

export const FIXTURES = join(import.meta.dirname, 'fixtures');
export const fixture = (name) => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
export const TRANSCRIPT_FIXTURE = join(FIXTURES, 'transcript-claude-2.1.346');
export const FIXTURE_SESSION = 'e387c693-07f9-4f3b-afd0-c828043223cf';
const FIXTURE_FILES = ['session.jsonl', 'session/subagents/agent-a41b8445d4bb92ece.jsonl', 'session/subagents/model-calls/calls.jsonl.record'];
export const fixtureText = () => FIXTURE_FILES.map((f) => readFileSync(join(TRANSCRIPT_FIXTURE, f), 'utf8'));

/** Copy the real transcript set into <dir>/<session>.jsonl (+ <session>/subagents/...), timestamps set to now. */
export function copyFixture(dir, sid = FIXTURE_SESSION) {
  const now = new Date().toISOString();
  for (const f of FIXTURE_FILES) {
    const dest = join(dir, f.replace(/^session/, sid));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(join(TRANSCRIPT_FIXTURE, f), 'utf8').replace(/"timestamp":"[^"]+"/g, `"timestamp":"${now}"`));
  }
  return join(dir, `${sid}.jsonl`);
}

export function tmp(prefix = 'pacegate-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export async function startApp(opts = {}) {
  const app = await createApp({ dbFile: ':memory:', distDir: join(tmpdir(), 'pacegate-no-dist'), log: () => {}, ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  app.url = `http://127.0.0.1:${app.server.address().port}`;
  return app;
}

/** Tiny client with a cookie jar. */
export function client(app) {
  let cookie = null;
  const c = async (method, path, body, { headers = {}, raw = false, csrf = true } = {}) => {
    const h = { ...headers };
    if (cookie) h.Cookie = cookie;
    if (csrf && method !== 'GET') h['X-Pacegate'] = '1';
    let payload;
    if (body !== undefined) { payload = typeof body === 'string' ? body : JSON.stringify(body); h['Content-Type'] ??= 'application/json'; }
    const res = await fetch(app.url + path, { method, headers: h, body: payload, redirect: 'manual' });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0].endsWith('=') ? null : sc.split(';')[0];
    if (raw) return res;
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  c.get = (p, o) => c('GET', p, undefined, o);
  c.post = (p, b, o) => c('POST', p, b ?? {}, o);
  c.patch = (p, b, o) => c('PATCH', p, b, o);
  c.del = (p, o) => c('DELETE', p, undefined, o);
  c.cookie = () => cookie;
  return c;
}

export async function adminClient(app, tz = 'UTC') {
  const c = client(app);
  const r = await c.post('/api/setup', { setup_token: app.setupToken, username: 'admin', password: 'correct-horse-1', org_name: 'Acme', timezone: tz, licensed_confirm: true });
  if (r.status !== 201) throw new Error(`setup failed ${r.status} ${r.text}`);
  return c;
}

/** create user (+ optional budget) and enroll a device through the API; returns { userId, token } */
export async function enrolledUser(app, admin, { name = 'Dana', email, budget, team_id } = {}) {
  const u = await admin.post('/api/users', { name, email, team_id });
  if (budget) await admin.post('/api/budgets', { scope: 'user', subject_id: u.json.id, ...budget });
  const code = await admin.post(`/api/users/${u.json.id}/enroll-codes`);
  const e = await fetch(`${app.url}/api/v1/enroll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.json.code, device: { hostname: 'test-host', platform: 'linux' } }) });
  const j = await e.json();
  return { userId: u.json.id, token: j.device_token, deviceId: j.device_id, code: code.json.code };
}

/**
 * One usage record as `pacegate usage-flush` sends it. `cost` (USD) is turned into input tokens at the model's
 * built-in input price, so test budgets stay readable (default model Haiku 4.5 = $1 per million input tokens: exact).
 */
export function usageRecord({ cost = 1.5, model = 'claude-haiku-4-5', session = 'sess-1', id = `msg_${Math.random().toString(36).slice(2)}`, input, output = 0, ...rest } = {}) {
  const price = BUILTIN_PRICES[modelKey(model)?.key]?.input || 1;
  return {
    id, request_id: `req_${id}`, session_id: session, sidechain: false, model, ts: new Date().toISOString(),
    input_tokens: input ?? Math.round((cost * 1e6) / price), output_tokens: output,
    cache_read_tokens: 0, cache_creation_tokens: 0, cache_creation_1h_tokens: 0, web_search_requests: 0, ...rest,
  };
}

export async function postUsage(app, token, records, headers = {}) {
  // array -> {records}; a single record (has id) -> {records: [it]}; any other object or string is sent as is
  const body = Array.isArray(records) ? { records } : records && records.id ? { records: [records] } : records;
  const r = await fetch(`${app.url}/api/v1/usage`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: typeof records === 'string' ? records : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
}

/** Run a CLI command as a child process. */
export function runCli(bin, args, { input = '', env = {}, timeout = 15000 } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const c = spawn(process.execPath, [bin, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    c.stdout.on('data', (d) => { stdout += d; });
    c.stderr.on('data', (d) => { stderr += d; });
    const t = setTimeout(() => c.kill('SIGKILL'), timeout);
    c.on('close', (code) => { clearTimeout(t); resolve({ code, stdout, stderr, ms: Date.now() - t0 }); });
    c.stdin.end(input);
  });
}
