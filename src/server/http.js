// Minimal router, body parsing, errors, static files. No framework.
import { createGunzip } from 'node:zlib';
import { readFileSync, statSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, extname, sep } from 'node:path';

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) { super(message || code); this.status = status; this.code = code; this.extra = extra; }
}

export class Router {
  constructor() { this.routes = []; }
  add(method, path, handler, opts = {}) {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handler, opts });
  }
  get(p, h, o) { this.add('GET', p, h, o); }
  post(p, h, o) { this.add('POST', p, h, o); }
  patch(p, h, o) { this.add('PATCH', p, h, o); }
  put(p, h, o) { this.add('PUT', p, h, o); }
  delete(p, h, o) { this.add('DELETE', p, h, o); }
  match(method, path) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) continue;
      const params = {};
      r.keys.forEach((k, i) => {
        try { params[k] = decodeURIComponent(m[i + 1]); }
        catch { throw new HttpError(400, 'bad_request', 'Malformed URL encoding'); }
      });
      return { route: r, params };
    }
    return pathMatched ? { methodNotAllowed: true } : null;
  }
}

const MAX_BODY = 1024 * 1024;

export function readBody(req, limit = MAX_BODY) {
  return new Promise((resolveP, reject) => {
    const enc = String(req.headers['content-encoding'] || '').toLowerCase();
    let stream = req;
    if (enc === 'gzip') { stream = req.pipe(createGunzip()); } else if (enc && enc !== 'identity') {
      reject(new HttpError(415, 'unsupported_media_type', `Content-Encoding ${enc} not supported`)); req.resume(); return;
    }
    const chunks = []; let size = 0; let done = false;
    stream.on('data', (c) => {
      size += c.length;
      if (size > limit && !done) { done = true; reject(new HttpError(413, 'payload_too_large', 'Body too large')); req.resume(); stream.destroy?.(); return; }
      if (!done) chunks.push(c);
    });
    stream.on('end', () => { if (!done) { done = true; resolveP(Buffer.concat(chunks)); } });
    stream.on('error', () => { if (!done) { done = true; reject(new HttpError(400, 'bad_request', 'Could not read body')); } });
  });
}

export async function readJson(req, limit) {
  const ct = String(req.headers['content-type'] || '');
  const buf = await readBody(req, limit);
  if (buf.length === 0) return {};
  if (ct && !ct.includes('json')) throw new HttpError(415, 'unsupported_media_type', 'Expected application/json');
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'bad_request', 'Malformed JSON'); }
}

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

export function send(res, status, body, headers = {}) {
  if (res.headersSent) return;
  const isStr = typeof body === 'string' || Buffer.isBuffer(body);
  const payload = body === undefined || status === 204 ? '' : isStr ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...SEC_HEADERS,
    'Cache-Control': 'no-store',
    ...(payload && !isStr ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
    ...headers,
  });
  res.end(payload);
}

export function sendError(res, err) {
  if (err.code === 'validation') return send(res, 400, { error: 'validation', message: 'Some fields are invalid', fields: err.fields });
  if (err instanceof HttpError) {
    const headers = err.extra.retryAfter ? { 'Retry-After': String(err.extra.retryAfter) } : {};
    return send(res, err.status, { error: err.code, message: err.message, ...(err.extra.retryAfter ? { retry_after_s: err.extra.retryAfter } : {}) }, headers);
  }
  return send(res, 500, { error: 'internal', message: 'Internal server error' });
}

// ---------- static dashboard ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json', '.webmanifest': 'application/manifest+json',
};

const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

export function placeholderHtml(version) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pacegate</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:10vh auto;padding:0 24px;color:#1b1f24;background:#fafafa}
@media(prefers-color-scheme:dark){body{color:#e6e6e6;background:#111}} code{background:rgba(127,127,127,.15);padding:2px 6px;border-radius:4px}</style></head>
<body><h1>Pacegate ${version}</h1><p>The server is running. The dashboard build was not found in <code>dashboard/dist</code>.</p>
<p>API health: <a href="/healthz">/healthz</a>. Build the dashboard with <code>npm run build:dashboard</code>, or use the published npm package or Docker image, which include it.</p></body></html>`;
}

/**
 * Static dashboard. Hashed files under /assets/ are cached for a year (immutable). index.html (and the SPA
 * fallback) is "no-cache" with an ETag, so browsers always revalidate and a rebuilt dist is picked up without a
 * restart: the file is re-read when its mtime or size changes.
 */
export function makeStatic(distDir, version) {
  const root = resolve(distDir);
  const indexFile = join(root, 'index.html');
  let index = null; // { key, body, etag }

  function loadIndex() {
    let st;
    try { st = statSync(indexFile); } catch { index = null; return null; }
    const key = `${st.mtimeMs}:${st.size}`;
    if (!index || index.key !== key) {
      const body = readFileSync(indexFile);
      index = { key, body, etag: `"${createHash('sha1').update(body).digest('base64url').slice(0, 22)}"` };
    }
    return index;
  }

  function sendIndex(req, res) {
    const idx = loadIndex();
    if (!idx) return send(res, 200, placeholderHtml(version), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP });
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP, 'Cache-Control': 'no-cache', ETag: idx.etag };
    if (etagMatches(req, idx.etag)) return send(res, 304, undefined, headers);
    return send(res, 200, req.method === 'HEAD' ? '' : idx.body, headers);
  }

  return function serveStatic(req, res, pathname) {
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { rel = '/'; }
    if (rel === '/' || rel === '/index.html') return sendIndex(req, res);
    const file = resolve(root, '.' + rel);
    if (file.startsWith(root + sep) && extname(file)) {
      try {
        const st = statSync(file);
        if (st.isFile()) {
          const immutable = rel.startsWith('/assets/');
          const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
          const headers = {
            ...SEC_HEADERS, 'Content-Security-Policy': CSP,
            'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
            'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
            ETag: etag,
          };
          if (etagMatches(req, etag)) { res.writeHead(304, headers); return res.end(); }
          res.writeHead(200, { ...headers, 'Content-Length': st.size });
          if (req.method === 'HEAD') return res.end();
          return createReadStream(file).pipe(res);
        }
      } catch { /* fall through */ }
      if (rel.startsWith('/assets/')) return send(res, 404, { error: 'not_found', message: 'Not found' });
    }
    // SPA fallback
    return sendIndex(req, res);
  };
}

function etagMatches(req, etag) {
  const inm = req.headers['if-none-match'];
  if (!inm) return false;
  const bare = (t) => t.trim().replace(/^W\//, '');
  return inm.split(',').some((t) => t.trim() === '*' || bare(t) === bare(etag));
}

export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

export function isHttps(req, trustProxy) {
  if (req.socket.encrypted) return true;
  return !!trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}
