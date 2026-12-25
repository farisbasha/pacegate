import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export const SESSION_COOKIE = 'pg_session';
const SESSION_IDLE_MS = 12 * 3600 * 1000;
const SESSION_MAX_MS = 7 * 24 * 3600 * 1000;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [alg, N, r, p, saltB64, keyB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(keyB64, 'base64');
    const key = await scrypt(String(password), Buffer.from(saltB64, 'base64'), expected.length, { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
    return timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Enroll code: 130 random bits as Crockford base32, grouped: PG-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX */
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function newEnrollCode() {
  const bytes = randomBytes(17);
  let bits = 0, val = 0, out = '';
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  out = out.slice(0, 26);
  return 'PG-' + out.match(/.{1,4}/g).join('-');
}
export function normalizeCode(code) {
  return String(code || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/^PG/, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

export function createSession(db, adminId) {
  const token = randomToken(32);
  const now = Date.now();
  db.run('INSERT INTO admin_sessions(token_hash, admin_id, created_at, expires_at, hard_expires_at) VALUES (?,?,?,?,?)',
    sha256(token), adminId, now, now + SESSION_IDLE_MS, now + SESSION_MAX_MS);
  return token;
}

export function readCookie(req, name) {
  const h = req.headers.cookie;
  if (!h) return null;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

/** Returns admin row (id, username, ...) or null. Slides the idle expiry. */
export function sessionAdmin(db, req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token || token.length > 200) return null;
  const h = sha256(token);
  const row = db.get(`SELECT s.expires_at, s.hard_expires_at, a.id, a.username, a.created_at, a.last_login_at
    FROM admin_sessions s JOIN admins a ON a.id = s.admin_id WHERE s.token_hash = ?`, h);
  const now = Date.now();
  if (!row || row.expires_at < now || row.hard_expires_at < now) return null;
  if (row.expires_at - now < SESSION_IDLE_MS - 60_000) {
    db.run('UPDATE admin_sessions SET expires_at = ? WHERE token_hash = ?', Math.min(now + SESSION_IDLE_MS, row.hard_expires_at), h);
  }
  req.sessionTokenHash = h;
  return { id: row.id, username: row.username, created_at: row.created_at, last_login_at: row.last_login_at };
}

export function sessionCookie(token, secure, maxAgeS = SESSION_MAX_MS / 1000) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeS}${secure ? '; Secure' : ''}`;
}
export function clearCookie(secure) {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

/** Fixed-window failure limiter: max `limit` failures per `windowMs` per key. */
export class RateLimiter {
  constructor(limit, windowMs) { this.limit = limit; this.windowMs = windowMs; this.map = new Map(); }
  _entry(key) {
    const now = Date.now();
    let e = this.map.get(key);
    if (!e || e.reset <= now) { e = { count: 0, reset: now + this.windowMs }; this.map.set(key, e); }
    if (this.map.size > 10000) for (const [k, v] of this.map) if (v.reset <= now) this.map.delete(k);
    return e;
  }
  /** seconds to wait, or 0 if allowed */
  blocked(key) { const e = this._entry(key); return e.count >= this.limit ? Math.ceil((e.reset - Date.now()) / 1000) : 0; }
  hit(key) { this._entry(key).count++; }
  reset(key) { this.map.delete(key); }
}

/** Device token -> device row joined with user, or null. */
export function deviceFromRequest(db, req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+(\S{20,200})$/i.exec(h);
  if (!m) return null;
  return db.get(`SELECT d.id AS device_id, d.user_id, d.revoked_at, d.account_email, u.name AS user_name, u.status, u.pause_message, u.team_id
    FROM devices d JOIN users u ON u.id = d.user_id WHERE d.token_hash = ?`, sha256(m[1])) || null;
}
