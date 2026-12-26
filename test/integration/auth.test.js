import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, client, adminClient } from '../helpers.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.close(); });

test('first-run setup gate and setup token', async () => {
  const c = client(app);
  assert.deepEqual((await c.get('/api/setup/status')).json, { needs_setup: true, setup_mode: 'token' });
  assert.equal((await c.get('/api/users')).status, 409);
  const bad = await c.post('/api/setup', { setup_token: 'nope', username: 'admin', password: 'correct-horse-1', org_name: 'Acme', timezone: 'UTC', licensed_confirm: true });
  assert.equal(bad.status, 401);
  const noConfirm = await c.post('/api/setup', { setup_token: app.setupToken, username: 'admin', password: 'correct-horse-1', org_name: 'Acme', timezone: 'UTC', licensed_confirm: false });
  assert.equal(noConfirm.status, 400);
  assert.ok(noConfirm.json.fields.licensed_confirm);
  const badTz = await c.post('/api/setup', { setup_token: app.setupToken, username: 'admin', password: 'correct-horse-1', org_name: 'Acme', timezone: 'Nope/Nope', licensed_confirm: true });
  assert.equal(badTz.status, 400);
  const admin = await adminClient(app, 'Europe/Berlin');
  const me = await admin.get('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.admin.username, 'admin');
  assert.equal(me.json.settings.timezone, 'Europe/Berlin');
  assert.ok(me.json.settings.licensed_confirmed_at);
  assert.equal((await c.post('/api/setup', { setup_token: 'x', username: 'b', password: 'correct-horse-1', org_name: 'A', timezone: 'UTC', licensed_confirm: true })).status, 409);
  assert.equal((await c.get('/api/setup/status')).json.needs_setup, false);
});

test('session cookie flags, CSRF header, 401 without session', async () => {
  const c = client(app);
  const r = await c.post('/api/auth/login', { username: 'admin', password: 'correct-horse-1' }, { raw: true });
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /pg_session=/); assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/);
  assert.doesNotMatch(sc, /Secure/, 'plain http without trust proxy: no Secure flag');
  assert.equal((await c.get('/api/users')).status, 200);
  assert.equal((await c.post('/api/teams', { name: 'X' }, { csrf: false })).json.error, 'csrf');
  assert.equal((await client(app).get('/api/users')).status, 401);
  assert.equal(r.headers.get('access-control-allow-origin'), null, 'no CORS');
  await c.post('/api/auth/logout');
  assert.equal((await c.get('/api/users')).status, 401);
});

test('malformed session cookie is ignored instead of causing a 500', async () => {
  const c = client(app);
  const r = await c.get('/api/auth/me', { headers: { Cookie: 'pg_session=%E0%A4%A' } });
  assert.equal(r.status, 401);
  const m = await c.get('/metrics', { headers: { Cookie: 'pg_session=%E0%A4%A' } });
  assert.equal(m.status, 401);
});

test('malformed percent-encoding in a path parameter is 400, not 500', async () => {
  const r = await client(app).get('/api/users/%E0%A4%A');
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'bad_request');
});

test('malformed JSON is 400, wrong content type is 415, validation errors list fields', async () => {
  const c = client(app);
  await c.post('/api/auth/login', { username: 'admin', password: 'correct-horse-1' });
  const r = await c('POST', '/api/teams', '{"name":', {});
  assert.equal(r.status, 400); assert.equal(r.json.error, 'bad_request');
  const r2 = await c('POST', '/api/teams', 'name=x', { headers: { 'Content-Type': 'text/plain' } });
  assert.equal(r2.status, 415);
  const r3 = await c.post('/api/budgets', { scope: 'galaxy', metric: 'usd', period: 'day', limit: -1 });
  assert.equal(r3.status, 400); assert.ok(r3.json.fields.scope); assert.ok(r3.json.fields.limit);
  const r4 = await c.patch('/api/users/999', { name: 'x' });
  assert.equal(r4.status, 404);
  assert.equal((await c.get('/api/nope')).status, 404);
});

test('login rate limit: 5 failures then 429 with Retry-After', async () => {
  const c = client(app);
  for (let i = 0; i < 5; i++) assert.equal((await c.post('/api/auth/login', { username: 'admin', password: 'wrong-password' })).status, 401);
  const r = await c.post('/api/auth/login', { username: 'admin', password: 'correct-horse-1' });
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) > 0);
  const audit = await adminFromDb();
  assert.ok(audit.some((a) => a.action === 'login.failure'));
});

async function adminFromDb() { return app.db.all('SELECT * FROM audit'); }

test('admins: cannot delete self or last admin; password change', async () => {
  const fresh = await startApp({ adminPassword: 'env-password-123' });
  try {
    const c = client(fresh);
    assert.equal((await c.get('/api/setup/status')).json.needs_setup, false);
    assert.equal((await c.post('/api/auth/login', { username: 'admin', password: 'env-password-123' })).status, 200);
    assert.equal((await c.del('/api/admins/1')).status, 409);
    const b = await c.post('/api/admins', { username: 'second', password: 'second-pass-1' });
    assert.equal(b.status, 201);
    assert.equal((await c.post('/api/admins', { username: 'second', password: 'second-pass-1' })).status, 409);
    assert.equal((await c.post('/api/auth/password', { current_password: 'nope', new_password: 'new-password-1' })).status, 401);
    assert.equal((await c.post('/api/auth/password', { current_password: 'env-password-123', new_password: 'new-password-1' })).status, 204);
    assert.equal((await c.del(`/api/admins/${b.json.id}`)).status, 204);
    assert.equal((await c.get('/api/admins')).json.items.length, 1);
  } finally { await fresh.close(); }
});

test('short ADMIN_PASSWORD is rejected at start', async () => {
  await assert.rejects(startApp({ adminPassword: 'short' }), /at least 10/);
});

test('trust proxy: Secure cookie behind https proxy, per-IP limiter uses X-Forwarded-For', async () => {
  const p = await startApp({ adminPassword: 'env-password-123', trustProxy: true });
  try {
    const r = await fetch(`${p.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.9' }, body: JSON.stringify({ username: 'admin', password: 'env-password-123' }) });
    assert.match(r.headers.get('set-cookie'), /Secure/);
    for (let i = 0; i < 5; i++) await fetch(`${p.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.10' }, body: JSON.stringify({ username: `u${i}`, password: 'wrong-wrong' }) });
    const blocked = await fetch(`${p.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.10' }, body: JSON.stringify({ username: 'admin', password: 'env-password-123' }) });
    assert.equal(blocked.status, 429);
    const other = await fetch(`${p.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.11' }, body: JSON.stringify({ username: 'admin', password: 'env-password-123' }) });
    assert.equal(other.status, 200);
  } finally { await p.close(); }
});
