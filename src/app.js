import http from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Game, GameError, DEFAULT_RULES } from './game.js';
import { parsePack, validateQuestions, PackError, packToCsv, LIMITS } from './questions.js';
import { toCsv } from './csv.js';
import { Store } from './store.js';
import { HostAuth, parseCookies, serializeCookie } from './auth.js';
import { qrSvg } from './qr.js';

const MAX_BODY = 2 * 1024 * 1024;
const HEARTBEAT_MS = 15_000;
const PLAYER_COOKIE = 'pq_player';
const NAME_COOKIE = 'pq_name';
const HOST_COOKIE = 'pq_host';
const PLAYER_COOKIE_AGE = 7 * 24 * 3600;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const PAGES = { '/': 'index.html', '/display': 'display.html', '/host': 'host.html' };

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: http: https:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const newId = () => randomUUID().replace(/-/g, '').slice(0, 12);

function envBool(v) {
  return ['1', 'true', 'yes', 'on'].includes(String(v ?? '').toLowerCase());
}

export function defaultSettings(env = process.env) {
  return {
    title: env.QUIZ_TITLE || 'Pub Quiz',
    publicUrl: env.PUBLIC_URL || '',
    rules: { ...DEFAULT_RULES },
  };
}

function validUrl(s) {
  if (s === '') return true;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password;
  } catch {
    return false;
  }
}

function sanitizeSettings(input, current) {
  const out = structuredClone(current);
  if (!input || typeof input !== 'object') throw new HttpError(400, 'Settings must be an object');
  if ('title' in input) {
    const t = String(input.title ?? '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 60) throw new HttpError(400, 'Title must be 1–60 characters');
    out.title = t;
  }
  if ('publicUrl' in input) {
    const u = String(input.publicUrl ?? '').trim().replace(/\/+$/, '');
    if (!validUrl(u)) throw new HttpError(400, 'Game URL must start with http:// or https://');
    out.publicUrl = u;
  }
  if ('wifi' in input) throw new HttpError(400, 'Wi-Fi settings are no longer supported');
  if (input.rules && typeof input.rules === 'object') {
    const r = input.rules;
    const int = (k, min, max, label) => {
      if (!(k in r)) return;
      const n = Number(r[k]);
      if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${label} must be ${min}–${max}`);
      out.rules[k] = n;
    };
    int('timeLimit', LIMITS.minTime, LIMITS.maxTime, 'Default time');
    int('points', 0, LIMITS.maxPoints, 'Default points');
    int('leaderboardEvery', 0, 50, 'Leaderboard frequency');
    for (const k of ['speedBonus', 'autoReveal', 'lockWhenAllAnswered']) if (k in r) out.rules[k] = Boolean(r[k]);
  }
  return out;
}

function packSummary(p) {
  const types = {};
  for (const q of p.questions) types[q.type] = (types[q.type] || 0) + 1;
  return {
    id: p.id,
    title: p.title,
    description: p.description ?? null,
    count: p.questions.length,
    types,
    builtin: Boolean(p.builtin),
    createdAt: p.createdAt ?? null,
    updatedAt: p.updatedAt ?? null,
  };
}

export async function createApp({
  dataDir = process.env.DATA_DIR,
  hostPassword = process.env.HOST_PASSWORD,
  secureCookies = envBool(process.env.SECURE_COOKIES),
  publicDir = new URL('../public/', import.meta.url).pathname,
  packsDir = new URL('../packs/', import.meta.url).pathname,
  env = process.env,
  log = console,
  gameOptions = {},
} = {}) {
  const store = await new Store(dataDir, { log }).init();
  let settings = { ...defaultSettings(env), ...((await store.read('settings.json')) || {}) };
  settings.rules = { ...DEFAULT_RULES, ...(settings.rules || {}) };

  const saveSettings = () => store.write('settings.json', settings);

  // Older versions stored home Wi-Fi credentials here; drop them so they are never served again.
  if ('wifi' in settings) {
    delete settings.wifi;
    await saveSettings();
  }

  const auth = await new HostAuth({
    envPassword: hostPassword,
    getStoredHash: () => settings.hostPasswordHash,
    setStoredHash: async (h) => {
      settings.hostPasswordHash = h;
      await saveSettings();
    },
  }).init();

  // ---- packs --------------------------------------------------------------------
  const builtinPacks = new Map();
  try {
    for (const file of (await readdir(packsDir)).sort()) {
      const ext = path.extname(file).toLowerCase();
      const format = { '.json': 'json', '.csv': 'csv', '.txt': 'text' }[ext];
      if (!format) continue;
      try {
        const parsed = parsePack(await readFile(path.join(packsDir, file), 'utf8'), {
          format,
          title: path.basename(file, ext),
        });
        const id = `builtin-${path.basename(file, ext).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
        builtinPacks.set(id, { id, builtin: true, ...parsed });
      } catch (e) {
        log.error?.(`built-in pack ${file} is invalid: ${e.errors?.join('; ') || e.message}`);
      }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }

  async function getPack(id) {
    if (builtinPacks.has(id)) return builtinPacks.get(id);
    if (!/^[a-z0-9]{1,24}$/.test(id)) return null;
    return store.read(`packs/${id}.json`);
  }

  async function listPacks() {
    const user = [];
    for (const key of await store.list('packs')) {
      const p = await store.read(key);
      if (p?.id && Array.isArray(p.questions)) user.push(p);
    }
    user.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    return [...user, ...builtinPacks.values()].map(packSummary);
  }

  // ---- game & live updates ----------------------------------------------------
  const clients = new Set();
  let broadcastQueued = false;

  const game = new Game({
    rules: () => settings.rules,
    onChange: () => {
      store.writeSoon('game.json', () => game.snapshot());
      queueBroadcast();
    },
    ...gameOptions,
  });
  const saved = await store.read('game.json');
  if (saved && !game.restore(saved)) log.warn?.('saved game could not be restored; starting fresh');

  function joinUrlFor(origin) {
    return settings.publicUrl || env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || origin;
  }

  function extras(role, client) {
    const e = { title: settings.title };
    if (role === 'display') {
      e.joinUrl = joinUrlFor(client?.origin ?? '');
    }
    return e;
  }

  function refreshConnections() {
    const m = new Map();
    for (const c of clients) {
      if (c.role !== 'player') continue;
      const p = game.playerByToken(c.token);
      if (p) m.set(p.id, (m.get(p.id) || 0) + 1);
    }
    game.connections = m;
  }

  function viewFor(client) {
    if (client.role === 'host') {
      refreshConnections();
      return { ...game.view('host'), ...extras('host', client) };
    }
    if (client.role === 'player') {
      const p = game.playerByToken(client.token);
      return { ...game.view('player', p?.id), ...extras('player', client) };
    }
    return { ...game.view('display'), ...extras('display', client) };
  }

  function send(client, view = viewFor(client)) {
    client.res.write(`event: state\ndata: ${JSON.stringify(view)}\n\n`);
  }

  function broadcast() {
    broadcastQueued = false;
    let hostView = null;
    for (const c of clients) {
      try {
        if (c.role === 'host') {
          if (!hostStreamValid(c)) continue;
          hostView ??= viewFor(c);
          send(c, hostView);
        } else {
          send(c);
        }
      } catch (e) {
        log.error?.(`broadcast failed: ${e.message}`);
      }
    }
  }

  function queueBroadcast() {
    if (broadcastQueued) return;
    broadcastQueued = true;
    setImmediate(broadcast);
  }

  // A host stream outlives the request that authorised it, so it is re-checked: logout,
  // a password change or session expiry must stop the flow of correct answers.
  function hostStreamValid(c) {
    if (c.role !== 'host' || auth.valid(c.hostToken)) return true;
    clients.delete(c);
    c.res.end();
    return false;
  }

  const heartbeat = setInterval(() => {
    for (const c of clients) if (hostStreamValid(c)) c.res.write(': ping\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();

  // ---- HTTP helpers -------------------------------------------------------------
  function originOf(req) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (!/^[a-z0-9.\-]+(:\d{1,5})?$/i.test(host) && !/^\[[0-9a-f:]+\](:\d{1,5})?$/i.test(host)) return '';
    return `${proto === 'https' ? 'https' : 'http'}://${host}`;
  }

  const trustedProxies = new Set(
    String(env.TRUSTED_PROXIES || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const bareIp = (a) => String(a || '').replace(/^::ffff:/, '');

  // X-Forwarded-For is only believed from a configured proxy (Traefik). The app is also
  // published on a direct LAN port, where anyone could invent a fresh address per request.
  function clientIp(req) {
    const peer = bareIp(req.socket.remoteAddress) || 'unknown';
    if (!trustedProxies.has(peer)) return peer;
    const hops = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((s) => bareIp(s.trim()))
      .filter(Boolean);
    return hops.length ? hops[hops.length - 1] : peer;
  }

  function sendJson(res, status, body, headers = {}) {
    const data = JSON.stringify(body);
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(data);
  }

  function sendText(res, status, body, type, headers = {}) {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
    res.end(body);
  }

  async function readJson(req) {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    // Requiring JSON is the CSRF guard: a cross-site form cannot send it without a
    // CORS preflight, which this server never approves.
    if (type !== 'application/json') throw new HttpError(415, 'Send JSON');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new HttpError(413, 'That is too large (2 MB max)');
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new HttpError(400, 'Invalid JSON');
    }
  }

  const staticCache = new Map();
  async function serveStatic(res, rel, method) {
    const file = path.resolve(publicDir, rel);
    if (!file.startsWith(path.resolve(publicDir) + path.sep)) throw new HttpError(404, 'Not found');
    const ext = path.extname(file).toLowerCase();
    if (!MIME[ext]) throw new HttpError(404, 'Not found');
    let body = staticCache.get(file);
    if (!body) {
      try {
        body = await readFile(file);
      } catch {
        throw new HttpError(404, 'Not found');
      }
      if (env.NODE_ENV === 'production') staticCache.set(file, body);
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext],
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      'Content-Length': body.length,
    });
    res.end(method === 'HEAD' ? undefined : body);
  }

  function openStream(req, res, client) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    client.res = res;
    clients.add(client);
    send(client);
    if (client.role === 'player') queueBroadcast();
    req.on('close', () => {
      clients.delete(client);
      if (client.role === 'player') queueBroadcast();
    });
  }

  function hostToken(req) {
    return parseCookies(req.headers.cookie)[HOST_COOKIE];
  }

  function requireHost(req) {
    if (!auth.valid(hostToken(req))) throw new HttpError(401, 'Host login required');
  }

  function hostCookie(token, maxAge) {
    return serializeCookie(HOST_COOKIE, token, { maxAge, sameSite: 'Strict', secure: secureCookies });
  }

  async function savePack(pack) {
    pack.updatedAt = Date.now();
    pack.createdAt ??= pack.updatedAt;
    await store.write(`packs/${pack.id}.json`, pack);
    return packSummary(pack);
  }

  function parseFromBody(body) {
    if (Array.isArray(body.questions)) {
      const title = String(body.title ?? '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.maxTitleLength);
      if (!title) throw new HttpError(400, 'Give the pack a title');
      const description = body.description ? String(body.description).slice(0, 300) : undefined;
      return { title, description, questions: validateQuestions(body.questions) };
    }
    if (typeof body.content !== 'string') throw new HttpError(400, 'Paste or upload some questions');
    return parsePack(body.content, { format: body.format, title: body.title });
  }

  // ---- game actions --------------------------------------------------------------
  async function gameAction(body) {
    const a = body.action;
    switch (a) {
      case 'load': {
        const ids = Array.isArray(body.packIds) ? body.packIds.filter((x) => typeof x === 'string') : [];
        if (ids.length === 0) throw new HttpError(400, 'Choose at least one question pack');
        const questions = [];
        const titles = [];
        for (const id of ids) {
          const p = await getPack(id);
          if (!p) throw new HttpError(404, `Pack ${id} not found`);
          questions.push(...p.questions);
          titles.push(p.title);
        }
        const limit = body.limit === undefined || body.limit === null || body.limit === '' ? undefined : Number(body.limit);
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new HttpError(400, 'Limit must be a positive number');
        return game.load(questions, { shuffleQuestions: Boolean(body.shuffleQuestions), limit, titles });
      }
      case 'next':
        return game.next();
      case 'start':
        return game.start();
      case 'lock':
        return game.lock();
      case 'reveal':
        return game.reveal();
      case 'leaderboard':
        return game.showLeaderboard();
      case 'extend':
        return game.extend(Number(body.seconds));
      case 'end':
        return game.end();
      case 'lobby':
        return game.backToLobby();
      case 'resetScores':
        return game.resetScores();
      case 'newContest':
        return game.newContest();
      case 'kick':
        return game.kick(String(body.playerId));
      case 'updateQuestion':
        return game.updateQuestion(Number(body.index), body.patch && typeof body.patch === 'object' ? body.patch : {});
      default:
        throw new HttpError(400, 'Unknown action');
    }
  }

  // ---- router ---------------------------------------------------------------------
  async function route(req, res) {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;
    const m = req.method;

    if (p === '/healthz' && (m === 'GET' || m === 'HEAD')) {
      return sendJson(res, 200, { ok: true, phase: game.phase, persistent: store.persistent });
    }

    if ((m === 'GET' || m === 'HEAD') && PAGES[p]) return serveStatic(res, PAGES[p], m);

    if (!p.startsWith('/api/')) {
      if (m !== 'GET' && m !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      if (p.includes('..') || p.includes('\0')) throw new HttpError(404, 'Not found');
      return serveStatic(res, p.slice(1), m);
    }

    // ---- public API
    if (p === '/api/info' && m === 'GET') {
      const origin = originOf(req);
      return sendJson(res, 200, {
        title: settings.title,
        joinUrl: joinUrlFor(origin),
      });
    }
    if (p === '/api/state' && m === 'GET') {
      const role = url.searchParams.get('role') === 'player' ? 'player' : 'display';
      const client = { role, token: parseCookies(req.headers.cookie)[PLAYER_COOKIE], origin: originOf(req) };
      return sendJson(res, 200, viewFor(client));
    }
    if (p === '/api/events' && m === 'GET') {
      const role = url.searchParams.get('role') === 'player' ? 'player' : 'display';
      return openStream(req, res, { role, token: parseCookies(req.headers.cookie)[PLAYER_COOKIE], origin: originOf(req) });
    }
    if (p === '/api/join' && m === 'POST') {
      const body = await readJson(req);
      const token = parseCookies(req.headers.cookie)[PLAYER_COOKIE];
      const { player, token: newToken } = game.join(body.name, token);
      return sendJson(res, 200, { me: { id: player.id, name: player.name } }, {
        'Set-Cookie': [
          serializeCookie(PLAYER_COOKIE, newToken, { maxAge: PLAYER_COOKIE_AGE, secure: secureCookies }),
          serializeCookie(NAME_COOKIE, player.name, { maxAge: 365 * 24 * 3600, httpOnly: false, secure: secureCookies }),
        ],
      });
    }
    if (p === '/api/leave' && m === 'POST') {
      await readJson(req);
      game.leave(parseCookies(req.headers.cookie)[PLAYER_COOKIE]);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': serializeCookie(PLAYER_COOKIE, '', { maxAge: 0 }) });
    }
    if (p === '/api/answer' && m === 'POST') {
      const body = await readJson(req);
      const player = game.playerByToken(parseCookies(req.headers.cookie)[PLAYER_COOKIE]);
      if (!player) throw new HttpError(401, 'Join the game first');
      game.answer(player.id, String(body.questionId ?? ''), body.choice);
      // Acknowledge receipt only. Saying anything about the answer here would be the
      // easiest leak of all: a glance at a neighbour's phone.
      return sendJson(res, 200, { received: true });
    }
    if (p === '/api/qr/join.svg' && m === 'GET') {
      const target = joinUrlFor(originOf(req));
      if (!target) throw new HttpError(404, 'No game URL');
      return sendText(res, 200, await qrSvg(target), MIME['.svg'], { 'Cache-Control': 'no-cache' });
    }

    // ---- host auth
    if (p === '/api/host/status' && m === 'GET') {
      return sendJson(res, 200, {
        configured: auth.isConfigured(),
        authenticated: auth.valid(hostToken(req)),
        passwordFromEnv: auth.passwordFromEnv(),
      });
    }
    if (p === '/api/host/setup' && m === 'POST') {
      const body = await readJson(req);
      const r = await auth.setup(body.password);
      if (!r.ok) throw new HttpError(r.status, r.error);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': hostCookie(r.token) });
    }
    if (p === '/api/host/login' && m === 'POST') {
      const body = await readJson(req);
      const r = await auth.login(body.password, clientIp(req));
      if (!r.ok) throw new HttpError(r.status, r.error);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': hostCookie(r.token) });
    }
    if (p === '/api/host/logout' && m === 'POST') {
      await readJson(req);
      auth.logout(hostToken(req));
      for (const c of [...clients]) hostStreamValid(c);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': hostCookie('', 0) });
    }

    if (!p.startsWith('/api/host/')) throw new HttpError(404, 'Not found');
    requireHost(req);

    if (p === '/api/host/password' && m === 'POST') {
      const body = await readJson(req);
      const r = await auth.changePassword(body.password);
      if (!r.ok) throw new HttpError(r.status, r.error);
      for (const c of [...clients]) hostStreamValid(c);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': hostCookie(r.token) });
    }
    if (p === '/api/host/events' && m === 'GET') {
      return openStream(req, res, { role: 'host', origin: originOf(req), hostToken: hostToken(req) });
    }
    if (p === '/api/host/settings' && m === 'GET') {
      const { hostPasswordHash, ...rest } = settings;
      return sendJson(res, 200, { ...rest, joinUrl: joinUrlFor(originOf(req)), persistent: store.persistent });
    }
    if (p === '/api/host/settings' && m === 'PUT') {
      settings = sanitizeSettings(await readJson(req), settings);
      await saveSettings();
      game.changed();
      const { hostPasswordHash, ...rest } = settings;
      return sendJson(res, 200, { ...rest, joinUrl: joinUrlFor(originOf(req)), persistent: store.persistent });
    }
    if (p === '/api/host/packs' && m === 'GET') return sendJson(res, 200, { packs: await listPacks() });
    if (p === '/api/host/packs/preview' && m === 'POST') {
      const parsed = parseFromBody(await readJson(req));
      return sendJson(res, 200, { title: parsed.title, format: parsed.format, questions: parsed.questions });
    }
    if (p === '/api/host/packs' && m === 'POST') {
      const parsed = parseFromBody(await readJson(req));
      const summary = await savePack({ id: newId(), title: parsed.title, description: parsed.description, questions: parsed.questions });
      return sendJson(res, 201, summary);
    }
    const packMatch = /^\/api\/host\/packs\/([a-z0-9-]{1,40})(\/export\.(csv|json))?$/.exec(p);
    if (packMatch) {
      const id = packMatch[1];
      const pack = await getPack(id);
      if (!pack) throw new HttpError(404, 'Pack not found');
      if (packMatch[2] && m === 'GET') {
        const safeName = pack.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'pack';
        if (packMatch[3] === 'csv') {
          return sendText(res, 200, toCsv(packToCsv(pack.questions)), MIME['.csv'], {
            'Content-Disposition': `attachment; filename="${safeName}.csv"`,
          });
        }
        const out = { title: pack.title, description: pack.description, questions: pack.questions.map(({ id: _id, ...q }) => q) };
        return sendText(res, 200, JSON.stringify(out, null, 2), MIME['.json'], {
          'Content-Disposition': `attachment; filename="${safeName}.json"`,
        });
      }
      if (packMatch[2]) throw new HttpError(405, 'Method not allowed');
      if (m === 'GET') return sendJson(res, 200, { ...pack, builtin: Boolean(pack.builtin) });
      if (pack.builtin) throw new HttpError(403, 'Built-in packs are read-only — save a copy to edit it');
      if (m === 'PUT') {
        const body = await readJson(req);
        const parsed = parseFromBody({ ...body, questions: body.questions ?? [] });
        return sendJson(res, 200, await savePack({ ...pack, ...parsed }));
      }
      if (m === 'DELETE') {
        await readJson(req);
        await store.remove(`packs/${id}.json`);
        return sendJson(res, 200, { ok: true });
      }
      throw new HttpError(405, 'Method not allowed');
    }
    if (p === '/api/host/game' && m === 'POST') {
      await gameAction(await readJson(req));
      return sendJson(res, 200, { ok: true, phase: game.phase });
    }
    if (p === '/api/host/results.csv' && m === 'GET') {
      const rows = [['rank', 'name', 'score'], ...game.standings().map((s) => [s.rank, s.name, s.score])];
      return sendText(res, 200, toCsv(rows), MIME['.csv'], { 'Content-Disposition': 'attachment; filename="results.csv"' });
    }
    throw new HttpError(404, 'Not found');
  }

  async function handler(req, res) {
    try {
      await route(req, res);
    } catch (e) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (e instanceof PackError) return sendJson(res, 422, { error: e.message, errors: e.errors });
      if (e instanceof GameError) return sendJson(res, e.status, { error: e.message, code: e.code });
      if (e instanceof HttpError) {
        if (req.url.startsWith('/api/') || e.status !== 404) return sendJson(res, e.status, { error: e.message });
        return sendText(res, 404, 'Not found', 'text/plain; charset=utf-8');
      }
      log.error?.(e);
      return sendJson(res, 500, { error: 'Something went wrong' });
    }
  }

  const server = http.createServer(handler);
  server.keepAliveTimeout = 65_000;
  // SSE streams are long-lived by design; the default request timeout would cut them.
  server.requestTimeout = 0;

  async function close() {
    clearInterval(heartbeat);
    game.clearTimers();
    for (const c of clients) c.res.end();
    clients.clear();
    await store.flush();
    const closed = new Promise((resolve) => server.close(() => resolve()));
    server.closeAllConnections?.();
    await closed;
  }

  return { server, game, store, auth, close, settings: () => settings };
}
