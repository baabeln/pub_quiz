import { randomBytes } from 'node:crypto';
import { qrSvg } from '../src/qr.js';

const players = 25;
const limit = 10_000;
const run = new AbortController();

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function step(label, action) {
  const start = performance.now();
  const timer = setTimeout(() => run.abort(new Error(`${label} exceeded ${limit / 1000}s`)), limit);
  try {
    const result = await action();
    console.log(`${label}: ${Math.round(performance.now() - start)} ms`);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function rehearse() {
  check(process.argv.length === 3 && process.env.HOST_PASSWORD,
    'Usage: set HOST_PASSWORD privately, then run node scripts/rehearse-quiz.mjs <quiz-origin>');
  const url = new URL(process.argv[2]);
  const base = url.origin;
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  check((local || url.protocol === 'https:') && url.href === `${base}/`,
    'Use a bare HTTPS origin (HTTP is allowed only on loopback).');

  async function request(path, { cookie, body, stream = false, acceptStatus = 200 } = {}) {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: stream ? run.signal : AbortSignal.any([run.signal, AbortSignal.timeout(limit)]),
    });
    if (response.status !== acceptStatus) {
      await response.body?.cancel();
      throw new Error(`${path}: unexpected HTTP ${response.status}`);
    }
    return response;
  }

  const json = async (path, options) => (await request(path, options)).json();
  const text = async (path) => (await request(path)).text();
  function session(response, name) {
    const setCookie = response.headers.getSetCookie().find((header) => header.startsWith(`${name}=`));
    check(setCookie && (local || /;\s*Secure(?:;|$)/i.test(setCookie)), `Missing or insecure ${name} cookie`);
    return setCookie.split(';')[0];
  }

  async function stream(role, cookie) {
    const response = await request(`/api/events?role=${role}`, { cookie, stream: true });
    check(response.headers.get('content-type')?.startsWith('text/event-stream'), `${role}: expected event stream`);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    return {
      async until(predicate) {
        while (!run.signal.aborted) {
          const end = buffer.indexOf('\n\n');
          if (end === -1) {
            const chunk = await reader.read();
            check(!chunk.done, `${role}: event stream disconnected`);
            buffer += chunk.value;
            continue;
          }
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (!frame.startsWith('event: state\ndata: ')) continue;
          const state = JSON.parse(frame.slice('event: state\ndata: '.length));
          if (predicate(state)) return state;
        }
        run.signal.throwIfAborted();
      },
      close: () => reader.cancel(),
    };
  }

  await step('Health, HTTPS/QR destination and host protection', async () => {
    const [health, info, qr, status] = await Promise.all([
      json('/healthz'), json('/api/info'), text('/api/qr/join.svg'), json('/api/host/status'),
      request('/api/host/settings', { acceptStatus: 401 }).then((res) => res.body.cancel()),
      text('/'), text('/display'),
    ]);
    check(health.ok && health.persistent, 'Expected a healthy service with writable storage');
    check(status.configured && status.passwordFromEnv, 'Set HOST_PASSWORD before using the rehearsal');
    check(info.joinUrl === base && qr === await qrSvg(base), `QR does not point to ${base}`);
  });

  const login = await request('/api/host/login', { body: { password: process.env.HOST_PASSWORD } });
  const host = session(login, 'pq_host');
  await login.json();
  const hostAction = (action, fields) => json('/api/host/game', { cookie: host, body: { action, ...fields } });
  const initial = await json('/api/state?role=display');
  check(initial.phase === 'lobby' && initial.playerCount === 0 && initial.questionCount === 0,
    'Use a fresh rehearsal lobby with zero players and no loaded questions');
  const { rules } = await json('/api/host/settings', { cookie: host });
  check(!rules.autoReveal, 'Turn off automatic reveal for this rehearsal');

  await hostAction('load', { packIds: ['builtin-general-knowledge'], limit: 1 });
  await hostAction('updateQuestion', { index: 0, patch: { timeLimit: 60 } });
  const prefix = `Rehearsal-${randomBytes(3).toString('hex')}`;
  const clients = await step(`${players} concurrent joins`, () => Promise.all(
    Array.from({ length: players }, async (_, i) => {
      const response = await request('/api/join', { body: { name: `${prefix}-${i + 1}` } });
      const cookie = session(response, 'pq_player');
      const { me } = await response.json();
      return { cookie, me };
    }),
  ));
  check(new Set(clients.map(({ me }) => me.id)).size === players, 'Expected distinct player identities');

  const display = await step(`${players} player streams + 1 display live`, async () => {
    const tv = await stream('display');
    await Promise.all([
      tv.until((state) => state.playerCount === players),
      ...clients.map(async (client) => {
        client.stream = await stream('player', client.cookie);
        await client.stream.until((state) => state.me?.id === client.me.id);
      }),
    ]);
    return tv;
  });

  const question = await step('Question delivered to every live stream', async () => {
    await hostAction('start');
    const [tv, ...states] = await Promise.all([
      display.until((state) => state.phase === 'question'),
      ...clients.map((client) => client.stream.until((state) => state.phase === 'question')),
    ]);
    check(states.every((state) => state.question.id === tv.question.id), 'Players received different questions');
    return tv.question;
  });

  await step(`${players} concurrent answers acknowledged`, () => Promise.all(clients.map(async ({ cookie }) => {
    const answer = await json('/api/answer', {
      cookie,
      body: { questionId: question.id, choice: [question.options[0].id] },
    });
    check(answer.received === true, 'An answer was not acknowledged');
  })));

  await step('Reveal delivered to every live stream', async () => {
    const current = await json('/api/state');
    if (current.phase === 'question') await hostAction('lock');
    await hostAction('reveal');
    const [tv, ...states] = await Promise.all([
      display.until((state) => state.phase === 'reveal'),
      ...clients.map((client) => client.stream.until((state) => state.phase === 'reveal')),
    ]);
    check(tv.reveal.noAnswer.length === 0 && tv.reveal.players.length === players, 'Reveal missed player answers');
    check(states.every((state) => state.myAnswer?.[0] === question.options[0].id), 'Player state missed an answer');
  });

  await step('Player reconnection restores identity and phase', async () => {
    const [player] = clients;
    await player.stream.close();
    const reopened = await stream('player', player.cookie);
    const state = await reopened.until((value) => value.phase === 'reveal');
    check(state.me?.id === player.me.id, 'Reconnect did not restore the player identity');
  });
  console.log(`PASS: ${players} concurrent players plus display at ${base}. Rehearsal data was left in place.`);
}

try {
  await rehearse();
} catch (error) {
  console.error(`Rehearsal failed: ${run.signal.reason?.message ?? error.message}`);
  process.exitCode = 1;
} finally {
  run.abort();
}
