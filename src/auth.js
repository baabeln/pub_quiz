import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const KEYLEN = 32;

export const MIN_PASSWORD = 6;
const WINDOW_MS = 5 * 60 * 1000;
const PER_IP_ATTEMPTS = 5;
// Caps guessing even from an attacker who rotates source addresses.
const GLOBAL_ATTEMPTS = 30;
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN);
  return `scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const [scheme, saltB64, keyB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64url');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64url'), expected.length);
  return timingSafeEqual(expected, actual);
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || k in out) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

export function serializeCookie(name, value, { maxAge, httpOnly = true, sameSite = 'Lax', secure = false, path = '/' } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=${path}; SameSite=${sameSite}`;
  if (maxAge !== undefined) c += `; Max-Age=${Math.floor(maxAge)}`;
  if (httpOnly) c += '; HttpOnly';
  if (secure) c += '; Secure';
  return c;
}

/**
 * Host access: either a password from the HOST_PASSWORD env var, or one chosen on first
 * visit to /host and stored hashed in settings. Sessions are in memory; a restart just
 * means logging in again.
 */
export class HostAuth {
  constructor({ envPassword, getStoredHash, setStoredHash, now = () => Date.now() }) {
    this.envPassword = envPassword || null;
    this.getStoredHash = getStoredHash;
    this.setStoredHash = setStoredHash;
    this.now = now;
    this.sessions = new Map();
    this.failures = new Map();
    this.globalFailures = { count: 0, first: 0 };
    this.setupPending = null;
    this.envHash = null;
  }

  async init() {
    if (this.envPassword) this.envHash = await hashPassword(this.envPassword);
    return this;
  }

  isConfigured() {
    return Boolean(this.envHash || this.getStoredHash());
  }

  passwordFromEnv() {
    return Boolean(this.envHash);
  }

  async setup(password) {
    // The pending check happens before any await, so two simultaneous first-run requests
    // cannot both claim the console.
    if (this.isConfigured() || this.setupPending) return { ok: false, status: 409, error: 'The host password is already set' };
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 200) {
      return { ok: false, status: 400, error: `Use a password of at least ${MIN_PASSWORD} characters` };
    }
    this.setupPending = (async () => this.setStoredHash(await hashPassword(password)))();
    try {
      await this.setupPending;
    } finally {
      this.setupPending = null;
    }
    return { ok: true, token: this.createSession() };
  }

  async changePassword(password) {
    if (this.envHash) return { ok: false, status: 409, error: 'The password comes from HOST_PASSWORD and cannot be changed here' };
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 200) {
      return { ok: false, status: 400, error: `Use a password of at least ${MIN_PASSWORD} characters` };
    }
    await this.setStoredHash(await hashPassword(password));
    this.sessions.clear();
    return { ok: true, token: this.createSession() };
  }

  bucket(ip) {
    const now = this.now();
    let f = this.failures.get(ip);
    if (!f || now - f.first > WINDOW_MS) {
      f = { count: 0, first: now };
      this.failures.set(ip, f);
    }
    if (now - this.globalFailures.first > WINDOW_MS) this.globalFailures = { count: 0, first: now };
    if (this.failures.size > 10_000) {
      for (const [k, v] of this.failures) if (now - v.first > WINDOW_MS) this.failures.delete(k);
    }
    return f;
  }

  async login(password, ip = 'unknown') {
    const f = this.bucket(ip);
    if (f.count >= PER_IP_ATTEMPTS || this.globalFailures.count >= GLOBAL_ATTEMPTS) {
      return { ok: false, status: 429, error: 'Too many attempts — wait a few minutes' };
    }
    const hash = this.envHash || this.getStoredHash();
    if (!hash) return { ok: false, status: 409, error: 'Set a host password first' };
    // Counted before the slow hash, so parallel guesses cannot all slip past the limit;
    // a successful login gives the slot back.
    f.count++;
    this.globalFailures.count++;
    if (await verifyPassword(String(password ?? ''), hash)) {
      f.count = Math.max(0, f.count - 1);
      this.globalFailures.count = Math.max(0, this.globalFailures.count - 1);
      return { ok: true, token: this.createSession() };
    }
    return { ok: false, status: 401, error: 'Wrong password' };
  }

  createSession() {
    const token = randomBytes(32).toString('base64url');
    this.sessions.set(token, this.now() + SESSION_TTL_MS);
    return token;
  }

  valid(token) {
    if (typeof token !== 'string') return false;
    const exp = this.sessions.get(token);
    if (!exp) return false;
    if (exp < this.now()) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  logout(token) {
    this.sessions.delete(token);
  }
}
