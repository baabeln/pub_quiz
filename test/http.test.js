import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

const quiet = { warn() {}, error() {}, log() {} };
let app;
let base;
let dir;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'pq-test-'));
  app = await createApp({
    dataDir: dir,
    env: { RENDER_EXTERNAL_URL: 'https://pub-quiz.example.test' },
    log: quiet,
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

class Client {
  constructor() {
    this.cookies = new Map();
  }
  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async req(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        cookie: this.cookieHeader(),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const v = kv.slice(i + 1);
      if (v === '' || /Max-Age=0/.test(c)) this.cookies.delete(kv.slice(0, i));
      else this.cookies.set(kv.slice(0, i), v);
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, res };
  }
  get(url) {
    return this.req('GET', url);
  }
  post(url, body = {}) {
    return this.req('POST', url, body);
  }
  /** Reads the first `state` event from an SSE endpoint. */
  async firstEvent(url) {
    const ctrl = new AbortController();
    const res = await fetch(base + url, { headers: { cookie: this.cookieHeader() }, signal: ctrl.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const reader = res.body.getReader();
    let buf = '';
    while (!buf.includes('event: state')  || !/event: state\ndata: .*\n\n/.test(buf)) {
      const { value } = await reader.read();
      buf += new TextDecoder().decode(value);
    }
    ctrl.abort();
    return JSON.parse(/event: state\ndata: (.*)\n\n/.exec(buf)[1]);
  }
}

const host = new Client();

test('health, pages and security headers', async () => {
  const c = new Client();
  const h = await c.get('/healthz');
  assert.equal(h.status, 200);
  assert.equal(h.data.ok, true);
  assert.equal(h.data.persistent, true);
  for (const page of ['/', '/display', '/host']) {
    const r = await c.get(page);
    assert.equal(r.status, 200, page);
    assert.match(r.res.headers.get('content-type'), /text\/html/);
    assert.match(r.res.headers.get('content-security-policy'), /default-src 'self'/);
  }
  assert.equal((await c.get('/../package.json')).status, 404);
  assert.equal((await c.get('/%2e%2e/package.json')).status, 404);
  assert.equal((await c.get('/api/nope')).status, 404);
});

test('Render refuses to listen without a strong configured host password', () => {
  const result = spawnSync(process.execPath, ['server.js'], {
    env: { ...process.env, RENDER: 'true', HOST_PASSWORD: '', PORT: '0' },
    encoding: 'utf8',
    timeout: 3000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Set HOST_PASSWORD/);
  assert.doesNotMatch(result.stdout, /listening/);
});

test('host setup, login, throttle and protection', async () => {
  const anon = new Client();
  assert.equal((await anon.get('/api/host/settings')).status, 401);
  assert.deepEqual((await anon.get('/api/host/status')).data, { configured: false, authenticated: false, passwordFromEnv: false });
  assert.equal((await host.post('/api/host/setup', { password: 'ab' })).status, 400);
  assert.equal((await host.post('/api/host/setup', { password: 'quizmaster' })).status, 200);
  assert.equal((await anon.post('/api/host/setup', { password: 'hijack!!' })).status, 409, 'setup only once');
  assert.equal((await host.get('/api/host/status')).data.authenticated, true);
  const form = await fetch(`${base}/api/host/game`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: host.cookieHeader() },
    body: 'action=end',
  });
  assert.equal(form.status, 415, 'non-JSON bodies are refused (CSRF guard)');

  const attacker = new Client();
  for (let i = 0; i < 5; i++) {
    // A spoofed X-Forwarded-For from an untrusted peer must not reset the limit.
    const r = await attacker.req('POST', '/api/host/login', { password: 'nope' + i }, { 'x-forwarded-for': `203.0.113.${i}` });
    assert.equal(r.status, 401);
  }
  assert.equal((await attacker.post('/api/host/login', { password: 'quizmaster' })).status, 429);
  app.auth.failures.clear();
  app.auth.globalFailures.count = 0;
});

test('settings and QR codes', async () => {
  const fallback = await new Client().get('/api/info');
  assert.equal(fallback.data.joinUrl, 'https://pub-quiz.example.test');
  const s = await host.get('/api/host/settings');
  assert.equal(s.data.wifi, undefined);
  assert.equal(s.data.hostPasswordHash, undefined);
  const wifi = await host.req('PUT', '/api/host/settings', { title: 'Sneaky', wifi: { ssid: 'Home', password: 'secret' } });
  assert.equal(wifi.status, 400);
  assert.match(wifi.data.error, /no longer supported/);
  assert.notEqual((await host.get('/api/host/settings')).data.title, 'Sneaky');
  const bad = await host.req('PUT', '/api/host/settings', { publicUrl: 'javascript:alert(1)' });
  assert.equal(bad.status, 400);
  const ok = await host.req('PUT', '/api/host/settings', {
    title: 'Friday Quiz',
    publicUrl: 'https://trivia.example.test/',
    rules: { timeLimit: 30, speedBonus: true, leaderboardEvery: 2 },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.publicUrl, 'https://trivia.example.test');
  const info = await new Client().get('/api/info');
  assert.deepEqual(info.data, { title: 'Friday Quiz', joinUrl: 'https://trivia.example.test' });
  assert.equal((await new Client().get('/api/qr/wifi.svg')).status, 404);
  assert.equal('wifi' in (await new Client().firstEvent('/api/events?role=display')), false);
  const qr = await new Client().get('/api/qr/join.svg');
  assert.equal(qr.status, 200);
  assert.match(qr.data, /<svg/);
});

test('packs: built-in, upload, preview errors, edit, export, delete', async () => {
  const list = await host.get('/api/host/packs');
  assert.ok(list.data.packs.some((p) => p.builtin), 'built-in sample packs are listed');

  const preview = await host.post('/api/host/packs/preview', { content: 'Q: x\n* a', format: 'auto' });
  assert.equal(preview.status, 422);
  assert.match(preview.data.errors[0], /line 1: needs at least 2/);

  const created = await host.post('/api/host/packs', {
    title: 'Test pack',
    content: 'question,correct,wrong1,wrong2\nCapital of Peru?,Lima,Quito,Bogota\nOcean between US and Europe?,Atlantic,Pacific,Indian',
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.count, 2);
  const full = await host.get(`/api/host/packs/${created.data.id}`);
  assert.equal(full.data.questions[0].text, 'Capital of Peru?');

  const edited = full.data.questions.map((q) => ({ ...q, timeLimit: 15 }));
  edited[1] = { ...edited[1], type: 'multi_select' };
  const put = await host.req('PUT', `/api/host/packs/${created.data.id}`, { title: 'Renamed', questions: edited });
  assert.equal(put.status, 200);
  assert.equal(put.data.title, 'Renamed');
  assert.equal(put.data.types.multi_select, 1);

  const csv = await host.get(`/api/host/packs/${created.data.id}/export.csv`);
  assert.match(csv.data, /^type,question,correct,wrong1,wrong2/);
  const builtinId = list.data.packs.find((p) => p.builtin).id;
  assert.equal((await host.req('DELETE', `/api/host/packs/${builtinId}`, {})).status, 403);

  const tmp = await host.post('/api/host/packs', { content: 'Q: t\n* a\n- b' });
  assert.equal((await host.req('DELETE', `/api/host/packs/${tmp.data.id}`, {})).status, 200);
  assert.equal((await host.get(`/api/host/packs/${tmp.data.id}`)).status, 404);
  assert.equal((await new Client().get(`/api/host/packs/${created.data.id}`)).status, 401);
});

test('full game over HTTP: cookies, answers, no leaks, reveal, leaderboard', async () => {
  const packs = (await host.get('/api/host/packs')).data.packs;
  const mine = packs.find((p) => p.title === 'Renamed');
  assert.equal((await host.post('/api/host/game', { action: 'load', packIds: [mine.id] })).status, 200);

  const alice = new Client();
  const bob = new Client();
  const j = await alice.post('/api/join', { name: 'Alice' });
  assert.equal(j.status, 200);
  assert.ok(alice.cookies.get('pq_player'), 'player cookie set');
  assert.equal(decodeURIComponent(alice.cookies.get('pq_name')), 'Alice');
  assert.equal((await bob.post('/api/join', { name: 'ALICE' })).status, 409);
  await bob.post('/api/join', { name: 'Bob' });
  const again = await alice.post('/api/join', { name: 'Alice' });
  assert.equal(again.data.me.id, j.data.me.id, 'cookie keeps the same player');

  const lobby = await new Client().firstEvent('/api/events?role=display');
  assert.deepEqual(lobby.players, ['Alice', 'Bob']);
  assert.equal(lobby.joinUrl, 'https://trivia.example.test');

  await host.post('/api/host/game', { action: 'next' });
  const pv = await alice.firstEvent('/api/events?role=player');
  assert.equal(pv.phase, 'question');
  assert.equal(pv.me.name, 'Alice');
  const raw = JSON.stringify(pv);
  assert.ok(!raw.includes('"correct"'), 'player stream never carries correctness');
  const dv = await new Client().get('/api/state?role=display');
  assert.ok(!JSON.stringify(dv.data).includes('"correct"'), 'display has no correctness before reveal');

  const hv = await host.firstEvent('/api/host/events');
  const right = hv.question.options.find((o) => o.correct).id;
  const wrong = hv.question.options.find((o) => !o.correct).id;
  const ans = await alice.post('/api/answer', { questionId: pv.question.id, choice: [right] });
  assert.deepEqual(ans.data, { received: true }, 'answer response carries no verdict');
  assert.equal((await alice.post('/api/answer', { questionId: pv.question.id, choice: [wrong] })).status, 409);
  assert.equal((await new Client().post('/api/answer', { questionId: pv.question.id, choice: [right] })).status, 401);
  await bob.post('/api/answer', { questionId: pv.question.id, choice: [wrong] });

  const locked = await alice.get('/api/state?role=player');
  assert.equal(locked.data.phase, 'locked', 'all answered → locked');
  assert.deepEqual(locked.data.myAnswer, [right]);

  await host.post('/api/host/game', { action: 'reveal' });
  const reveal = (await new Client().get('/api/state?role=display')).data.reveal;
  assert.deepEqual(reveal.options.find((o) => o.id === right).names, ['Alice']);
  assert.deepEqual(reveal.options.find((o) => o.id === wrong).names, ['Bob']);
  const pr = await alice.get('/api/state?role=player');
  assert.ok(!JSON.stringify(pr.data).includes('correct'), 'still nothing on the phone at reveal');
  assert.equal(pr.data.me.score, undefined);

  await host.post('/api/host/game', { action: 'leaderboard' });
  const lb = await alice.get('/api/state?role=player');
  assert.equal(lb.data.me.rank, 1);
  assert.ok(lb.data.me.score > 0);
  const results = await host.get('/api/host/results.csv');
  assert.match(results.data, /1,Alice,\d+/);

  const kicked = await host.post('/api/host/game', { action: 'kick', playerId: hv.players.find((p) => p.name === 'Bob').id });
  assert.equal(kicked.status, 200);
  assert.equal((await bob.get('/api/state?role=player')).data.me, null);
  assert.equal((await host.post('/api/host/game', { action: 'bogus' })).status, 400);
});

test('host stream is closed on logout', async () => {
  const second = new Client();
  assert.equal((await second.post('/api/host/login', { password: 'quizmaster' })).status, 200);
  const res = await fetch(`${base}/api/host/events`, { headers: { cookie: second.cookieHeader() } });
  const reader = res.body.getReader();
  await reader.read();
  await second.post('/api/host/logout');
  let done = false;
  const deadline = Date.now() + 3000;
  while (!done && Date.now() < deadline) ({ done } = await reader.read());
  assert.ok(done, 'stream ended after logout');
  assert.equal((await second.get('/api/host/settings')).status, 401);
});

test('state survives a restart', async () => {
  await app.store.flush();
  const app2 = await createApp({ dataDir: dir, env: {}, log: quiet });
  try {
    assert.equal(app2.game.phase, app.game.phase);
    assert.equal(app2.game.players.size, app.game.players.size);
    assert.equal(app2.settings().title, 'Friday Quiz');
    assert.ok(app2.auth.isConfigured(), 'host password persisted');
  } finally {
    await app2.close();
  }
});

test('legacy Wi-Fi settings are removed on startup', async () => {
  await app.store.flush();
  const legacyDir = await mkdtemp(path.join(tmpdir(), 'pq-legacy-'));
  const saved = JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8'));
  saved.wifi = { ssid: 'Home', password: 'secret', security: 'WPA', hidden: false };
  await writeFile(path.join(legacyDir, 'settings.json'), JSON.stringify(saved));
  const app2 = await createApp({ dataDir: legacyDir, env: {}, log: quiet });
  try {
    assert.equal('wifi' in app2.settings(), false);
    await app2.store.flush();
    const file = JSON.parse(await readFile(path.join(legacyDir, 'settings.json'), 'utf8'));
    assert.equal('wifi' in file, false);
    assert.equal(file.title, 'Friday Quiz');
    assert.equal(file.hostPasswordHash, saved.hostPasswordHash);
    assert.ok(app2.auth.isConfigured(), 'host password kept');
  } finally {
    await app2.close();
    await rm(legacyDir, { recursive: true, force: true });
  }
});
