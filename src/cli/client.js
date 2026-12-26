// HTTP client with a hard TOTAL deadline (DNS + connect + TLS + response), unlike socket idle timeouts.
import http from 'node:http';
import https from 'node:https';

/** -> { ok, status, json, error, ms } ; never throws */
export function request(method, url, { token, body, timeoutMs = 1500 } = {}) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    let done = false;
    let timer;
    const finish = (r) => { if (!done) { done = true; if (timer) clearTimeout(timer); resolve({ ...r, ms: Date.now() - t0 }); } };
    let u;
    try { u = new URL(url); } catch { return finish({ ok: false, error: 'bad_url' }); }
    const mod = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!mod) return finish({ ok: false, error: 'bad_url' });
    let payload;
    try {
      payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    } catch (e) {
      return finish({ ok: false, error: e.code || 'bad_body' });
    }
    let req;
    try {
      req = mod.request(u, {
        method,
        headers: {
          Accept: 'application/json', 'User-Agent': 'pacegate-cli',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        },
      }, (res) => {
        const chunks = []; let size = 0;
        res.on('data', (c) => { size += c.length; if (size < 2_000_000) chunks.push(c); });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          if (String(res.headers['content-type'] || '').includes('json')) { try { json = JSON.parse(text); } catch { json = null; } }
          finish({ ok: res.statusCode >= 200 && res.statusCode < 300 && json !== null, status: res.statusCode, json, error: json ? undefined : 'not_json' });
        });
        res.on('error', () => finish({ ok: false, status: res.statusCode, error: 'read_error' }));
      });
    } catch (e) {
      return finish({ ok: false, error: e.code || 'request_error' });
    }
    timer = setTimeout(() => { req.destroy(); finish({ ok: false, error: 'timeout' }); }, timeoutMs);
    req.on('error', (e) => finish({ ok: false, error: e.code || 'network_error' }));
    if (payload) req.write(payload);
    req.end();
  });
}
