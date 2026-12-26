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

test('an invalid header value resolves with its error code instead of rejecting', async () => {
  const r = await request('GET', 'http://127.0.0.1:1/', { token: 'bad\ntoken' });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'ERR_INVALID_CHAR');
  assert.equal(typeof r.ms, 'number');
});

test('a body that cannot be serialized resolves with bad_body instead of rejecting', async () => {
  const body = {};
  body.self = body;
  const r = await request('POST', 'http://127.0.0.1:1/', { body });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'bad_body');
  assert.equal(typeof r.ms, 'number');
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
