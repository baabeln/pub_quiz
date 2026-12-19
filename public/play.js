import { h, clear, api, subscribe, countdown, getCookie, LETTERS, SHAPES, TYPE_LABELS, ordinal } from './common.js';

const app = document.getElementById('app');
let state = null;
let live = null;
let stopTimer = null;
let renderedKey = null;
let selection = new Set();
let submitting = false;
let joinError = '';
let leftOnPurpose = false;

function toast(text, ok = false) {
  const t = h('div', { class: `toast${ok ? ' ok' : ''}` }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 3000);
}

function top() {
  return h(
    'div',
    { class: 'top' },
    h('span', {}, state?.title ?? 'Pub Quiz'),
    h('span', {}, state?.me ? `👤 ${state.me.name}` : ''),
  );
}

function message(emoji, title, ...rest) {
  return h('div', { class: 'msg' }, h('div', { class: 'emoji' }, emoji), h('h2', {}, title), ...rest);
}

function renderJoin() {
  const input = h('input', {
    id: 'name',
    name: 'name',
    maxlength: 20,
    autocomplete: 'nickname',
    autocapitalize: 'words',
    enterkeyhint: 'go',
    placeholder: 'e.g. Quizzy McQuizface',
    value: getCookie('pq_name') || '',
    required: true,
  });
  const err = h('p', { class: 'error' }, joinError);
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Join game');
  const form = h(
    'form',
    {
      class: 'card',
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        try {
          await api('POST', '/api/join', { name: input.value });
          joinError = '';
          leftOnPurpose = false;
          // The player cookie only exists now, so the stream must reconnect to carry it.
          live.reconnect();
        } catch (ex) {
          err.textContent = ex.message;
          btn.disabled = false;
        }
      },
    },
    h('div', { class: 'field' }, h('label', { for: 'name' }, 'Your name for this game'), input),
    err,
    btn,
  );
  clear(
    app,
    top(),
    h('h1', {}, state?.title ?? 'Pub Quiz'),
    state && state.contestId && !leftOnPurpose && getCookie('pq_name') && !state.me
      ? h('p', { class: 'hint' }, 'A new game has started — join again to play.')
      : null,
    form,
    h('p', { class: 'hint' }, 'The questions appear on the TV and here. Answers are revealed on the TV only.'),
  );
  setTimeout(() => input.focus(), 50);
}

async function leave() {
  if (!confirm('Leave the game? Your score will be lost.')) return;
  leftOnPurpose = true;
  await api('POST', '/api/leave', {}).catch(() => {});
  live.reconnect();
}

function renderLobby() {
  clear(
    app,
    top(),
    message(
      '🎉',
      `You're in, ${state.me.name}!`,
      h('p', { class: 'big' }, 'Watch the TV — the game will start soon.'),
      h('p', { class: 'muted' }, `${state.playerCount} player${state.playerCount === 1 ? '' : 's'} joined`),
    ),
    h('button', { class: 'linkish', type: 'button', onclick: leave }, 'Change name / leave'),
  );
}

function timerEl() {
  const num = h('div', { class: 'timer-num' });
  const fill = h('i');
  stopTimer = countdown(state.startedAt, state.endsAt, live.serverNow, (secs, frac, changed) => {
    num.textContent = secs;
    num.classList.toggle('low', secs <= 5 && secs > 0);
    fill.style.width = `${frac * 100}%`;
    if (changed && secs === 0) {
      setTimeout(() => {
        renderedKey = null;
        render();
      }, 300);
    }
  });
  return h('div', { class: 'timer-wrap' }, num, h('div', { class: 'timer-bar' }, fill));
}

async function submit(choice) {
  if (submitting) return;
  submitting = true;
  try {
    await api('POST', '/api/answer', { questionId: state.question.id, choice });
    state.myAnswer = choice;
    navigator.vibrate?.(40);
    renderedKey = null;
    render();
  } catch (e) {
    toast(e.message);
  } finally {
    submitting = false;
  }
}

function chosenChips(q, ids) {
  return h(
    'div',
    { class: 'chosen' },
    ids.map((id) => {
      const i = q.options.findIndex((o) => o.id === id);
      return h('span', { class: `c${i}` }, `${SHAPES[i]} ${LETTERS[i]}. ${q.options[i]?.text ?? ''}`);
    }),
  );
}

function renderQuestion() {
  const q = state.question;
  const open = state.phase === 'question' && live.serverNow() < state.endsAt;
  if (state.myAnswer) {
    // Identical for right and wrong answers by design: nothing here may hint at the result.
    return clear(
      app,
      top(),
      h('p', { class: 'muted center' }, `Question ${q.number} of ${q.total}`),
      open ? timerEl() : null,
      message('🔒', 'Answer locked in', chosenChips(q, state.myAnswer), h('p', { class: 'muted' }, 'Eyes on the TV for the reveal.')),
    );
  }
  if (!open) {
    return clear(app, top(), message('⏰', "Time's up!", h('p', { class: 'muted' }, 'No answer this time. Watch the TV.')));
  }
  const multi = q.type === 'multi_select';
  const submitBtn = multi
    ? h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          disabled: selection.size === 0,
          onclick: () => submit([...selection]),
        },
        'Submit answer',
      )
    : null;
  const buttons = q.options.map((o, i) =>
    h(
      'button',
      {
        class: `answer c${i}${selection.has(o.id) ? ' picked' : ''}`,
        type: 'button',
        'aria-pressed': multi ? String(selection.has(o.id)) : null,
        onclick: (e) => {
          if (!multi) return submit([o.id]);
          if (selection.has(o.id)) selection.delete(o.id);
          else selection.add(o.id);
          e.currentTarget.classList.toggle('picked', selection.has(o.id));
          e.currentTarget.setAttribute('aria-pressed', String(selection.has(o.id)));
          submitBtn.disabled = selection.size === 0;
        },
      },
      h('span', { class: 'shape' }, SHAPES[i]),
      h('span', {}, `${LETTERS[i]}. ${o.text}`),
    ),
  );
  clear(
    app,
    top(),
    h(
      'div',
      { class: 'row' },
      h('span', { class: 'muted grow' }, `Q${q.number}/${q.total} · ${TYPE_LABELS[q.type]}`),
      q.speedBonus ? h('span', { class: 'badge speed' }, '⚡ Speed') : null,
    ),
    timerEl(),
    h('p', { class: 'q-text' }, q.text),
    q.image ? h('img', { class: 'q-image', src: q.image, alt: '', referrerpolicy: 'no-referrer' }) : null,
    multi ? h('p', { class: 'hint' }, 'Select every correct answer, then submit.') : null,
    h('div', { class: 'answers' }, buttons),
    submitBtn,
  );
}

function renderReveal() {
  clear(app, top(), message('📺', 'Eyes on the TV!', h('p', { class: 'muted' }, 'The answer is being revealed.')));
}

function renderStanding(final) {
  const me = state.me;
  clear(
    app,
    top(),
    message(
      final ? '🏁' : '📊',
      final ? 'Game over!' : 'Leaderboard',
      h('div', { class: 'rank-big' }, ordinal(me.rank)),
      h('p', { class: 'big' }, `${me.score} points · ${state.playerCount} players`),
      h('p', { class: 'muted' }, final ? 'Thanks for playing!' : 'Check the TV for the full board.'),
    ),
  );
}

function keyOf() {
  if (!state) return '';
  return [state.contestId, state.phase, state.me?.id ?? '', state.me?.name ?? '', state.question?.id ?? '', state.endsAt ?? '', state.myAnswer ? 1 : 0, state.me?.rank ?? '', state.me?.score ?? '', state.title, state.phase === 'lobby' ? state.playerCount : ''].join('#');
}

function render() {
  const key = keyOf();
  if (key === renderedKey) return;
  renderedKey = key;
  if (stopTimer) stopTimer();
  stopTimer = null;
  if (!state.me) return renderJoin();
  switch (state.phase) {
    case 'lobby':
      return renderLobby();
    case 'question':
    case 'locked':
      return renderQuestion();
    case 'reveal':
      return renderReveal();
    case 'leaderboard':
      return renderStanding(false);
    case 'final':
      return renderStanding(true);
  }
}

live = subscribe('/api/events?role=player', (s) => {
  if (state?.question?.id !== s.question?.id) selection = new Set();
  const onJoinForm = Boolean(document.getElementById('name'));
  state = s;
  // Game progress must not rebuild the join form under someone typing their name.
  if (!s.me && onJoinForm) return;
  render();
});
