import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { request } from '../../src/cli/client.js';

test('a malformed URL resolves with bad_url instead of rejecting', async () => {
  const r = await request('GET', 'not a url');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'bad_url');
  assert.equal(typeof r.ms, 'number');
});

test('a non-http URL resolves with bad_url', async () => {
  const r = await request('GET', 'ftp://example.test/');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'bad_url');
});

test('a slow server still resolves with timeout', async () => {
  const server = createServer(() => {});
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const r = await request('GET', `http://127.0.0.1:${server.address().port}/`, { timeoutMs: 25 });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'timeout');
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
