import { h, clear, subscribe, countdown, LETTERS, SHAPES, TYPE_LABELS, ordinal, movement } from './common.js';

const stage = document.getElementById('stage');
const conn = document.getElementById('conn');
const fsBtn = document.getElementById('fs');

let renderedKey = null;
let stopTimer = null;
let live;
let refs = {};

fsBtn.addEventListener('click', async () => {
  try {
    await document.documentElement.requestFullscreen();
  } catch {
    /* casting a tab does not need it */
  }
});
document.addEventListener('fullscreenchange', () => fsBtn.classList.toggle('hidden', Boolean(document.fullscreenElement)));

let cursorTimer;
document.addEventListener('mousemove', () => {
  document.body.classList.add('show-cursor');
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => document.body.classList.remove('show-cursor'), 2500);
});

// A TV that dims mid-question is the one failure a host cannot fix from their phone.
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') await navigator.wakeLock.request('screen');
  } catch {
    /* not supported or not allowed; harmless */
  }
}
document.addEventListener('visibilitychange', keepAwake);
keepAwake();

function bar(state, left) {
  return h('header', { class: 'bar' }, h('span', {}, state.title), h('span', {}, left ?? ''));
}

function joinHint(state) {
  return state.joinUrl ? h('div', { class: 'join-hint' }, `Join: ${state.joinUrl.replace(/^https?:\/\//, '')}`) : null;
}

function qMeta(q) {
  return [
    q.category ? h('span', { class: 'badge' }, q.category) : null,
    ' ',
    h('span', {}, `Question ${q.number} of ${q.total}`),
    ' · ',
    h('span', {}, TYPE_LABELS[q.type]),
    ' · ',
    h('span', {}, `${q.points} pts`),
    q.speedBonus ? [' ', h('span', { class: 'badge speed' }, '⚡ Speed bonus')] : null,
  ];
}

function tile(o, i, extra = []) {
  return h(
    'div',
    { class: `tile c${i}`, dataset: { id: o.id } },
    h('span', { class: 'shape' }, SHAPES[i]),
    h('div', { class: 'body' }, h('span', { class: 'label' }, `${LETTERS[i]}. ${o.text}`), ...extra),
  );
}

function renderLobby(state) {
  const players = state.players || [];
  const joinCard = h(
    'div',
    { class: 'qr-card' },
    h('h2', {}, 'Open the game'),
    h('img', { src: `/api/qr/join.svg?v=${encodeURIComponent(state.joinUrl || '')}`, alt: 'Game QR code' }),
    h('div', { class: 'caption' }, h('strong', {}, (state.joinUrl || '').replace(/^https?:\/\//, ''))),
  );
  refs.players = h('div', { class: 'players-lobby' });
  refs.count = h('p', { class: 'waiting' });
  clear(
    stage,
    bar(state, state.questionCount ? `${state.questionCount} questions ready` : ''),
    h('h1', { class: 'title' }, state.title),
    h('p', { class: 'subtitle' }, 'Scan to play — pick a name on your phone'),
    h('div', { class: 'qr-row' }, joinCard),
    refs.count,
    refs.players,
  );
  updateLobby(state);
}

function updateLobby(state) {
  const players = state.players || [];
  const existing = new Set([...refs.players.children].map((c) => c.textContent));
  const want = new Set(players);
  for (const c of [...refs.players.children]) if (!want.has(c.textContent)) c.remove();
  for (const name of players) if (!existing.has(name)) refs.players.append(h('span', { class: 'chip' }, name));
  refs.count.textContent = players.length
    ? `${players.length} player${players.length === 1 ? '' : 's'} in — waiting for the host to start`
    : 'Waiting for players…';
}

function renderQuestion(state) {
  const q = state.question;
  const locked = state.phase === 'locked';
  refs.timerNum = h('div', { class: 'timer-num' });
  refs.timerBar = h('i');
  refs.answered = h('span');
  const tiles = h('div', { class: `tiles${locked ? ' locked' : ''}` }, q.options.map((o, i) => tile(o, i)));
  clear(
    stage,
    bar(state, qMeta(q)),
    h(
      'div',
      { class: 'q-main' },
      h('p', { class: 'q-text' }, q.text),
      q.image ? h('img', { class: 'q-image', src: q.image, alt: '', referrerpolicy: 'no-referrer' }) : null,
      locked ? h('p', { class: 'banner' }, "Time's up!") : null,
      tiles,
    ),
    locked
      ? null
      : h('div', { class: 'timer-wrap' }, refs.timerNum, h('div', { class: 'timer-bar' }, refs.timerBar)),
    h('div', { class: 'status-line' }, refs.answered, h('span', {}, q.type === 'multi_select' ? 'Pick every correct answer' : '')),
    joinHint(state),
  );
  if (!locked) {
    stopTimer = countdown(state.startedAt, state.endsAt, live.serverNow, (secs, frac) => {
      refs.timerNum.textContent = secs;
      refs.timerNum.classList.toggle('low', secs <= 5 && secs > 0);
      refs.timerBar.style.width = `${frac * 100}%`;
    });
  }
  updateQuestion(state);
}

function updateQuestion(state) {
  refs.answered.textContent = `${state.answeredCount} of ${state.playerCount} answered`;
}

function renderReveal(state) {
  const r = state.reveal;
  const answered = r.players.length || 1;
  const tiles = h(
    'div',
    { class: 'tiles revealed' },
    r.options.map((o, i) => {
      const fill = h('i');
      const el = tile(o, i, [
        h('div', { class: 'bar' }, fill),
        o.names.length ? h('div', { class: 'names' }, o.names.map((n) => h('span', {}, n))) : null,
      ]);
      el.classList.add(o.correct ? 'right' : 'wrong');
      el.append(h('span', { class: 'count' }, o.names.length));
      if (o.correct) el.append(h('span', { class: 'tick' }, '✓'));
      requestAnimationFrame(() => requestAnimationFrame(() => (fill.style.width = `${(o.names.length / answered) * 100}%`)));
      return el;
    }),
  );
  const leaders = r.players.filter((p) => p.correct).slice(0, 5);
  clear(
    stage,
    bar(state, qMeta(r)),
    h(
      'div',
      { class: 'q-main' },
      h('p', { class: 'q-text' }, r.text),
      tiles,
      h(
        'p',
        { class: 'subtitle' },
        r.players.length === 0
          ? 'Nobody answered!'
          : `${r.correctCount} of ${r.players.length} got it right${r.correctCount === 0 ? ' — ouch!' : ''}`,
      ),
      leaders.length
        ? h(
            'div',
            { class: 'round-leaders' },
            leaders.map((p, i) => h('span', {}, `${i === 0 ? (r.speedBonus ? '⚡ ' : '🏅 ') : ''}${p.name}`, h('b', {}, `+${p.points}`))),
          )
        : null,
      r.noAnswer.length ? h('p', { class: 'no-answer' }, `No answer: ${r.noAnswer.join(', ')}`) : null,
    ),
  );
}

function boardLines(standings, max) {
  return standings.slice(0, max).map((s, i) => {
    const mv = movement(s.rank, s.prevRank);
    const line = h(
      'div',
      { class: 'line' },
      h('span', { class: 'rank' }, ordinal(s.rank)),
      h('span', {}, s.name),
      h('span', { class: `move ${mv.cls}` }, mv.text),
      h('span', { class: 'delta' }, s.lastPoints ? `+${s.lastPoints}` : ''),
      h('span', { class: 'score' }, s.score),
    );
    line.style.animationDelay = `${i * 80}ms`;
    return line;
  });
}

function renderLeaderboard(state) {
  const s = state.standings || [];
  const max = 10;
  clear(
    stage,
    bar(state, state.questionsAsked > 0 ? `After ${state.questionsAsked} of ${state.questionCount} questions` : ''),
    h('h1', { class: 'title' }, 'Leaderboard'),
    s.length ? h('div', { class: 'board' }, boardLines(s, max)) : h('p', { class: 'waiting' }, 'No players yet'),
    s.length > max ? h('p', { class: 'board-more' }, `…and ${s.length - max} more`) : null,
    joinHint(state),
  );
}

function renderFinal(state) {
  const s = state.standings || [];
  const top = s.slice(0, 3);
  const order = [top[1], top[0], top[2]];
  const classes = ['p2', 'p1', 'p3'];
  clear(
    stage,
    bar(state, 'Final results'),
    h('h1', { class: 'title' }, s.length ? `🏆 ${top[0].name} wins!` : 'Game over'),
    h(
      'div',
      { class: 'podium' },
      order.map((p, i) =>
        p
          ? h(
              'div',
              { class: `place ${classes[i]}` },
              h('div', { class: 'name' }, p.name),
              h('div', { class: 'block' }, ordinal(p.rank), h('small', {}, `${p.score} pts`)),
            )
          : h('div', { class: 'place' }),
      ),
    ),
    s.length > 3 ? h('div', { class: 'board' }, boardLines(s.slice(3), 7)) : null,
  );
}

function keyOf(state) {
  const qid = state.question?.id ?? state.reveal?.id ?? '';
  const lb = state.standings ? state.standings.map((s) => `${s.name}:${s.score}`).join('|') : '';
  return [state.contestId, state.phase, qid, state.title, state.joinUrl, state.endsAt ?? '', lb].join('#');
}

function render(state) {
  const key = keyOf(state);
  if (key === renderedKey) {
    if (state.phase === 'lobby') updateLobby(state);
    else if (state.phase === 'question' || state.phase === 'locked') updateQuestion(state);
    return;
  }
  renderedKey = key;
  if (stopTimer) stopTimer();
  stopTimer = null;
  refs = {};
  document.title = `${state.title} — TV`;
  switch (state.phase) {
    case 'lobby':
      return renderLobby(state);
    case 'question':
    case 'locked':
      return renderQuestion(state);
    case 'reveal':
      return renderReveal(state);
    case 'leaderboard':
      return renderLeaderboard(state);
    case 'final':
      return renderFinal(state);
  }
}

live = subscribe('/api/events?role=display', render, (s) => conn.classList.toggle('hidden', s === 'live'));
