import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Alerts } from '../../src/server/alerts.js';

function startServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch {}
      handler(req, res, { raw, json });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: (path = '/') => `http://127.0.0.1:${port}${path}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('Alerts.post() formats Slack and JSON webhook payloads, sets headers, and handles 500/302', async () => {
  const received = [];
  let redirectTargetHits = 0;

  const srv = await startServer((req, res, body) => {
    if (req.url === '/redirect-target') {
      redirectTargetHits++;
      res.writeHead(200).end('ok');
      return;
    }
    received.push({
      url: req.url,
      method: req.method,
      contentType: req.headers['content-type'],
      userAgent: req.headers['user-agent'],
      json: body.json,
    });
    if (req.url === '/fail') {
      res.writeHead(500).end('error');
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/redirect-target' }).end();
      return;
    }
    res.writeHead(200).end('ok');
  });

  const alerts = new Alerts({}, {});
  const payload = {
    event: 'warn',
    org: 'Acme',
    user: { id: 'u1', name: 'Alice' },
    budget: { id: 'b1', label: 'Daily' },
    message: 'Alice is at 80% of Daily',
    ts: '2026-12-21T00:00:00.000Z',
  };

  try {
    const slackRes = await alerts.post({ kind: 'slack', url: srv.url('/slack') }, payload);
    assert.deepEqual(slackRes, { ok: true, status: 200 });

    const jsonRes = await alerts.post({ kind: 'json', url: srv.url('/json') }, payload);
    assert.deepEqual(jsonRes, { ok: true, status: 200 });

    const [slackReq, jsonReq] = received;
    assert.equal(slackReq.method, 'POST');
    assert.equal(slackReq.contentType, 'application/json');
    assert.equal(slackReq.userAgent, 'pacegate');
    assert.deepEqual(slackReq.json, { text: `Pacegate: ${payload.message}` });

    assert.equal(jsonReq.method, 'POST');
    assert.equal(jsonReq.contentType, 'application/json');
    assert.equal(jsonReq.userAgent, 'pacegate');
    assert.deepEqual(jsonReq.json, payload);

    const failRes = await alerts.post({ kind: 'json', url: srv.url('/fail') }, payload);
    assert.deepEqual(failRes, { ok: false, status: 500 });

    const redirectRes = await alerts.post({ kind: 'json', url: srv.url('/redirect') }, payload);
    assert.equal(redirectRes.ok, false);
    assert.equal(redirectTargetHits, 0, '302 redirect must not be followed');
  } finally {
    await srv.close();
  }
});
