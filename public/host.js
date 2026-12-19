import { h, clear, api, subscribe, countdown, LETTERS, TYPE_LABELS, ordinal } from './common.js';

const app = document.getElementById('app');

let hv = null; // live host view
let live = null;
let tab = 'game';
let packs = [];
let settings = null;
let editor = null; // { id|null, title, questions[] }
let stopTimer = null;
let sheetKey = null;
let importResult = null;

function toast(text, ok = false) {
  const t = h('div', { class: `toast${ok ? ' ok' : ''}` }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), ok ? 2000 : 4500);
}

async function act(action, extra = {}) {
  try {
    await api('POST', '/api/host/game', { action, ...extra });
  } catch (e) {
    toast(e.message);
  }
}

// ---------------------------------------------------------------- auth screens
function authScreen(configured) {
  const pw = h('input', { type: 'password', id: 'pw', autocomplete: configured ? 'current-password' : 'new-password', required: true, minlength: configured ? null : 6 });
  const err = h('p', { class: 'error' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, configured ? 'Log in' : 'Set password & continue');
  clear(
    app,
    h(
      'form',
      {
        class: 'card login',
        onsubmit: async (e) => {
          e.preventDefault();
          btn.disabled = true;
          try {
            await api('POST', configured ? '/api/host/login' : '/api/host/setup', { password: pw.value });
            start();
          } catch (ex) {
            err.textContent = ex.message;
            btn.disabled = false;
          }
        },
      },
      h('h1', {}, configured ? 'Host login' : 'Welcome, quizmaster'),
      configured
        ? null
        : h('p', { class: 'muted' }, 'Choose a host password. Only the host console needs it — players just scan and play.'),
      h('div', { class: 'field' }, h('label', { for: 'pw' }, 'Password'), pw),
      err,
      btn,
    ),
  );
  pw.focus();
}

// ---------------------------------------------------------------- shell
function shell() {
  const tabs = h(
    'nav',
    { class: 'tabs' },
    [
      ['game', '🎮 Game'],
      ['questions', '❓ Questions'],
      ['settings', '⚙️ Settings'],
    ].map(([id, label]) =>
      h('button', { type: 'button', class: tab === id ? 'active' : '', onclick: () => switchTab(id) }, label),
    ),
  );
  return h(
    'header',
    { class: 'top' },
    h('h1', {}, hv?.title ?? 'Pub Quiz', ' — host'),
    tabs,
    h('a', { href: '/display', target: '_blank', rel: 'noopener', class: 'btn small' }, '📺 TV screen'),
    h('a', { href: '/', target: '_blank', rel: 'noopener', class: 'btn small' }, '📱 Player page'),
    h(
      'button',
      {
        type: 'button',
        class: 'btn small',
        onclick: async () => {
          await api('POST', '/api/host/logout', {}).catch(() => {});
          location.reload();
        },
      },
      'Log out',
    ),
  );
}

function switchTab(id) {
  tab = id;
  sheetKey = null;
  if (id === 'questions' || id === 'game') loadPacks();
  if (id === 'settings') loadSettings();
  render();
}

const containers = {};

function render() {
  if (stopTimer) stopTimer();
  stopTimer = null;
  containers.body = h('div');
  clear(app, h('main', {}, shell(), containers.body));
  if (tab === 'game') renderGame();
  else if (tab === 'questions') renderQuestions();
  else renderSettings();
}

// ---------------------------------------------------------------- game tab
function leaderboardDue() {
  const every = hv.rules.leaderboardEvery;
  return every > 0 && (hv.index + 1) % every === 0;
}

function isLast() {
  return hv.index >= hv.questionCount - 1;
}

function nextLabel() {
  switch (hv.phase) {
    case 'lobby':
      return hv.questionCount ? `▶ Start game (${hv.questionCount} questions)` : null;
    case 'question':
      return '🔒 Lock answers now';
    case 'locked':
      return '👀 Reveal answer';
    case 'reveal':
      if (isLast()) return '🏁 Show final results';
      return leaderboardDue() ? '📊 Show leaderboard' : '➡ Next question';
    case 'leaderboard':
      if (hv.afterLeaderboard === 'lobby') return '↩ Back to lobby';
      if (hv.afterLeaderboard === 'final' || isLast()) return '🏁 Show final results';
      return '➡ Next question';
    default:
      return null;
  }
}

function renderGame() {
  containers.control = h('section', { class: 'card' });
  containers.current = h('section', { class: 'card' });
  containers.sheet = h('section', { class: 'card' });
  containers.players = h('section', { class: 'card' });
  containers.load = h('section', { class: 'card' });
  clear(
    containers.body,
    h(
      'div',
      { class: 'grid' },
      h('div', {}, containers.control, containers.current, containers.sheet),
      h('div', {}, containers.players, containers.load),
    ),
  );
  sheetKey = null;
  updateGame();
}

function updateGame() {
  if (!hv || !containers.control?.isConnected) return;
  renderControl();
  renderCurrent();
  renderSheet();
  renderPlayers();
  renderLoad();
}

function renderControl() {
  if (stopTimer) stopTimer();
  stopTimer = null;
  const label = nextLabel();
  const inQ = hv.phase === 'question';
  const timer = inQ ? h('div', { class: 'timer-wrap' }, h('div', { class: 'timer-num' }), h('div', { class: 'timer-bar' }, h('i'))) : null;
  if (timer) {
    const [num, barWrap] = timer.children;
    stopTimer = countdown(hv.startedAt, hv.endsAt, live.serverNow, (secs, frac) => {
      num.textContent = secs;
      num.classList.toggle('low', secs <= 5 && secs > 0);
      barWrap.firstChild.style.width = `${frac * 100}%`;
    });
  }
  const confirmAct = (msg, action) => () => confirm(msg) && act(action);
  clear(
    containers.control,
    h(
      'div',
      { class: 'row' },
      h('span', { class: 'phase grow' }, hv.phase),
      hv.index >= 0 ? h('span', { class: 'badge' }, `Q ${hv.index + 1} / ${hv.questionCount}`) : null,
      h('span', { class: 'badge' }, `${hv.playerCount} players`),
    ),
    timer,
    ['question', 'locked'].includes(hv.phase)
      ? h(
          'p',
          { class: 'muted' },
          `${hv.answeredCount} of ${hv.playerCount} answered`,
          hv.waitingOn?.length ? ` — waiting on ${hv.waitingOn.join(', ')}` : '',
        )
      : null,
    hv.phase === 'lobby' && !hv.questionCount ? h('p', { class: 'warn' }, 'Load a question pack below to get started.') : null,
    label ? h('button', { class: 'btn primary next-btn', type: 'button', onclick: () => act('next') }, label) : null,
    h(
      'div',
      { class: 'controls' },
      inQ ? h('button', { class: 'btn small', type: 'button', onclick: () => act('extend', { seconds: 10 }) }, '+10 s') : null,
      ['question', 'locked'].includes(hv.phase)
        ? h('button', { class: 'btn small', type: 'button', onclick: () => act('reveal') }, 'Reveal now')
        : null,
      ['reveal', 'lobby', 'final'].includes(hv.phase) && hv.playerCount
        ? h('button', { class: 'btn small', type: 'button', onclick: () => act('leaderboard') }, '📊 Leaderboard')
        : null,
      !['lobby', 'final'].includes(hv.phase)
        ? h('button', { class: 'btn small', type: 'button', onclick: confirmAct('End the game now and show final results?', 'end') }, 'End game')
        : null,
      ['reveal', 'leaderboard', 'final'].includes(hv.phase)
        ? h('button', { class: 'btn small', type: 'button', onclick: confirmAct('Go back to the lobby? Scores are kept.', 'lobby') }, 'Back to lobby')
        : null,
      h('button', { class: 'btn small', type: 'button', onclick: confirmAct('Reset every score to 0?', 'resetScores') }, 'Reset scores'),
      h(
        'button',
        { class: 'btn small danger', type: 'button', onclick: confirmAct('Start a new contest? Everyone has to join again.', 'newContest') },
        'New contest',
      ),
      h('a', { class: 'btn small', href: '/api/host/results.csv' }, '⬇ Results CSV'),
    ),
  );
}

function optionLine(o, i, extra) {
  return h(
    'div',
    { class: `opt c${i}${o.correct ? ' right' : ''}` },
    h('span', { class: 'sw' }),
    h('span', {}, `${LETTERS[i]}. ${o.text}`),
    extra,
    o.correct ? h('span', { class: 'mark' }, '✓') : null,
  );
}

function renderCurrent() {
  const q = hv.question || hv.reveal;
  containers.current.classList.toggle('hidden', !q);
  if (!q) return;
  clear(
    containers.current,
    h('h2', {}, `Question ${q.number}: `, h('span', { class: 'muted' }, TYPE_LABELS[q.type])),
    h('p', {}, q.text),
    q.options.map((o, i) => optionLine(o, i, o.names ? h('span', { class: 'muted' }, ` — ${o.names.length}: ${o.names.join(', ')}`) : null)),
    hv.reveal?.noAnswer?.length ? h('p', { class: 'muted' }, `No answer: ${hv.reveal.noAnswer.join(', ')}`) : null,
  );
}

function renderSheet() {
  const key = JSON.stringify([hv.questions.map((q) => [q.id, q.type, q.timeLimit, q.points, q.speedBonus, q.asked]), hv.index, hv.phase, hv.rules]);
  if (key === sheetKey) return;
  // Re-rendering under an in-progress edit would eat the keystrokes.
  if (containers.sheet.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON') return;
  sheetKey = key;
  if (!hv.questions.length) {
    clear(containers.sheet, h('h2', {}, 'Run sheet'), h('p', { class: 'muted' }, 'No questions loaded.'));
    return;
  }
  const r = hv.rules;
  const update = async (index, patch) => {
    try {
      await api('POST', '/api/host/game', { action: 'updateQuestion', index, patch });
      toast('Saved', true);
    } catch (e) {
      toast(e.message);
      sheetKey = null;
      renderSheet();
    }
  };
  const numInput = (q, field, min, max) =>
    h('input', {
      class: 'text',
      type: 'number',
      min,
      max,
      value: q[field] ?? '',
      placeholder: String(r[field]),
      disabled: q.asked,
      onchange: (e) => update(q.index, { [field]: e.target.value === '' ? null : Number(e.target.value) }),
    });
  clear(
    containers.sheet,
    h('h2', {}, 'Run sheet ', h('span', { class: 'muted' }, hv.packTitles?.length ? `— ${hv.packTitles.join(', ')}` : '')),
    h('p', { class: 'muted' }, 'Blank fields use the defaults from Settings. Changes apply to questions not yet asked.'),
    h(
      'div',
      { style: 'overflow-x:auto' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, ['#', 'Question', 'Format', 'Time (s)', 'Points', 'Speed'].map((t) => h('th', {}, t)))),
        h(
          'tbody',
          {},
          hv.questions.map((q) =>
            h(
              'tr',
              { class: q.asked ? 'asked' : q.index === hv.index ? 'current' : '' },
              h('td', {}, q.index + 1),
              h('td', { title: q.options.map((o) => `${o.correct ? '✓' : '✗'} ${o.text}`).join('\n') }, q.text.length > 70 ? `${q.text.slice(0, 70)}…` : q.text),
              h(
                'td',
                {},
                q.type === 'true_false'
                  ? 'True / False'
                  : h(
                      'select',
                      { class: 'text', disabled: q.asked, onchange: (e) => update(q.index, { type: e.target.value }) },
                      ['multiple_choice', 'multi_select'].map((t) => h('option', { value: t, selected: q.type === t }, TYPE_LABELS[t])),
                    ),
              ),
              h('td', {}, numInput(q, 'timeLimit', 5, 300)),
              h('td', {}, numInput(q, 'points', 0, 10000)),
              h(
                'td',
                {},
                h(
                  'select',
                  {
                    class: 'text',
                    disabled: q.asked,
                    onchange: (e) => update(q.index, { speedBonus: e.target.value === '' ? null : e.target.value === 'on' }),
                  },
                  h('option', { value: '', selected: q.speedBonus === null }, `Default (${r.speedBonus ? 'on' : 'off'})`),
                  h('option', { value: 'on', selected: q.speedBonus === true }, 'On'),
                  h('option', { value: 'off', selected: q.speedBonus === false }, 'Off'),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

function renderPlayers() {
  clear(
    containers.players,
    h('h2', {}, `Players (${hv.players.length})`),
    hv.players.length
      ? h(
          'table',
          {},
          h('thead', {}, h('tr', {}, ['', 'Name', 'Score', ''].map((t) => h('th', {}, t)))),
          h(
            'tbody',
            {},
            hv.players.map((p) =>
              h(
                'tr',
                {},
                h('td', {}, ordinal(p.rank)),
                h('td', {}, h('span', { class: `dot${p.connected ? ' on' : ''}`, title: p.connected ? 'connected' : 'offline' }), ' ', p.name),
                h('td', {}, p.score),
                h(
                  'td',
                  {},
                  h(
                    'button',
                    { class: 'btn small', type: 'button', title: 'Remove player', onclick: () => confirm(`Remove ${p.name}?`) && act('kick', { playerId: p.id }) },
                    '✕',
                  ),
                ),
              ),
            ),
          ),
        )
      : h('p', { class: 'muted' }, 'Nobody has joined yet. Open the TV screen so people can scan the QR code.'),
  );
}

let loadKey = null;
function renderLoad() {
  const canLoad = ['lobby', 'final'].includes(hv.phase);
  const key = JSON.stringify([packs.map((p) => [p.id, p.count, p.title]), canLoad]);
  if (key === loadKey && containers.load.childElementCount) return;
  loadKey = key;
  const shuffle = h('input', { type: 'checkbox', id: 'shuf' });
  const limit = h('input', { class: 'text', type: 'number', min: 1, placeholder: 'all', id: 'lim', style: 'max-width:100px' });
  const boxes = packs.map((p) => ({ p, box: h('input', { type: 'checkbox', value: p.id }) }));
  clear(
    containers.load,
    h('h2', {}, 'Load questions'),
    canLoad ? null : h('p', { class: 'muted' }, 'Finish or end the current game to load a different set.'),
    h(
      'div',
      { class: 'packs' },
      boxes.map(({ p, box }) =>
        h('label', {}, box, h('span', {}, p.title), h('span', { class: 'muted' }, ` (${p.count})`), p.builtin ? h('span', { class: 'badge' }, 'sample') : null),
      ),
    ),
    h('label', { class: 'check' }, shuffle, 'Shuffle question order'),
    h('div', { class: 'row' }, h('label', { for: 'lim' }, 'Only use the first'), limit, h('span', {}, 'questions')),
    h(
      'div',
      { class: 'row', style: 'margin-top:10px' },
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          disabled: !canLoad,
          onclick: async () => {
            const ids = boxes.filter((b) => b.box.checked).map((b) => b.p.id);
            if (!ids.length) return toast('Tick at least one pack');
            await act('load', { packIds: ids, shuffleQuestions: shuffle.checked, limit: limit.value ? Number(limit.value) : undefined });
            toast('Questions loaded', true);
          },
        },
        'Load into game',
      ),
      h('button', { class: 'btn small', type: 'button', onclick: () => switchTab('questions') }, 'Manage packs…'),
    ),
  );
}

async function loadPacks() {
  try {
    packs = (await api('GET', '/api/host/packs')).packs;
    loadKey = null;
    if (tab === 'game' && hv) renderLoad();
    if (tab === 'questions' && !editor) renderQuestions();
  } catch (e) {
    toast(e.message);
  }
}

// ---------------------------------------------------------------- questions tab
function renderQuestions() {
  if (!containers.body?.isConnected) return;
  if (editor) return renderEditor();
  const title = h('input', { class: 'text', id: 'ptitle', placeholder: 'e.g. Friday Night Round 1', maxlength: 100 });
  const format = h(
    'select',
    { class: 'text', id: 'pfmt' },
    [
      ['auto', 'Detect automatically'],
      ['csv', 'CSV / spreadsheet'],
      ['text', 'Plain text'],
      ['json', 'JSON'],
    ].map(([v, l]) => h('option', { value: v }, l)),
  );
  const content = h('textarea', {
    class: 'text',
    id: 'pcontent',
    spellcheck: 'false',
    placeholder: 'Paste questions here, or choose a file above.\n\nQ: What is the capital of France?\n* Paris\n- Lyon\n- Nice\n\nQ: The sun is a star\nTF: true',
  });
  const file = h('input', {
    type: 'file',
    accept: '.csv,.txt,.json,text/csv,text/plain,application/json',
    onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 2 * 1024 * 1024) return toast('That file is over 2 MB');
      content.value = await f.text();
      if (!title.value) title.value = f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
      const ext = f.name.split('.').pop().toLowerCase();
      format.value = { csv: 'csv', json: 'json', txt: 'text' }[ext] || 'auto';
    },
  });
  const result = h('div');
  const showResult = () => {
    if (!importResult) return clear(result);
    if (importResult.errors) {
      return clear(result, h('div', { class: 'errors' }, h('strong', {}, 'Fix these and try again:'), h('ul', {}, importResult.errors.map((e) => h('li', {}, e)))));
    }
    const qs = importResult.questions;
    clear(
      result,
      h(
        'div',
        { class: 'preview' },
        h('p', {}, h('strong', {}, `${qs.length} question${qs.length === 1 ? '' : 's'} look good`), ` (${importResult.format})`),
        h(
          'ol',
          {},
          qs.slice(0, 50).map((q) =>
            h('li', {}, q.text, ' ', h('span', { class: 'muted' }, `— ${TYPE_LABELS[q.type]}; ✓ ${q.options.filter((o) => o.correct).map((o) => o.text).join(', ')}`)),
          ),
        ),
        qs.length > 50 ? h('p', { class: 'muted' }, `…and ${qs.length - 50} more`) : null,
      ),
    );
  };
  const send = async (save) => {
    try {
      const body = { title: title.value || undefined, format: format.value, content: content.value };
      if (save) {
        const r = await api('POST', '/api/host/packs', body);
        toast(`Saved "${r.title}" (${r.count} questions)`, true);
        importResult = null;
        content.value = '';
        title.value = '';
        await loadPacks();
      } else {
        importResult = await api('POST', '/api/host/packs/preview', body);
      }
    } catch (e) {
      importResult = { errors: e.data?.errors || [e.message] };
    }
    showResult();
  };
  showResult();

  const packList = packs.map((p) =>
    h(
      'div',
      { class: 'pack-row' },
      h(
        'div',
        { class: 't' },
        h('strong', {}, p.title),
        ' ',
        p.builtin ? h('span', { class: 'badge' }, 'sample') : null,
        h('div', { class: 'muted' }, `${p.count} questions · ${Object.entries(p.types).map(([t, n]) => `${n} ${TYPE_LABELS[t].toLowerCase()}`).join(', ')}`),
      ),
      h('button', { class: 'btn small', type: 'button', onclick: () => openEditor(p) }, p.builtin ? 'Copy & edit' : 'Edit'),
      h('a', { class: 'btn small', href: `/api/host/packs/${p.id}/export.csv` }, 'CSV'),
      h('a', { class: 'btn small', href: `/api/host/packs/${p.id}/export.json` }, 'JSON'),
      p.builtin
        ? null
        : h(
            'button',
            {
              class: 'btn small danger',
              type: 'button',
              onclick: async () => {
                if (!confirm(`Delete "${p.title}"?`)) return;
                try {
                  await api('DELETE', `/api/host/packs/${p.id}`, {});
                  await loadPacks();
                } catch (e) {
                  toast(e.message);
                }
              },
            },
            'Delete',
          ),
    ),
  );

  clear(
    containers.body,
    h(
      'div',
      { class: 'grid' },
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Add questions'),
        h(
          'p',
          { class: 'muted' },
          'Upload a spreadsheet (CSV), a plain-text list, or JSON — or paste it. Mark correct answers and add the wrong ones; answer order is shuffled for you. Templates: ',
          h('a', { href: '/templates/questions-template.csv', download: '' }, 'CSV'),
          ' · ',
          h('a', { href: '/templates/questions-template.txt', download: '' }, 'text'),
          ' · ',
          h('a', { href: '/templates/questions-template.json', download: '' }, 'JSON'),
        ),
        h('div', { class: 'form-grid' }, h('div', { class: 'field' }, h('label', { for: 'ptitle' }, 'Pack title'), title), h('div', { class: 'field' }, h('label', { for: 'pfmt' }, 'Format'), format)),
        h('div', { class: 'field', style: 'margin:10px 0' }, h('label', {}, 'File'), file),
        h('div', { class: 'field' }, h('label', { for: 'pcontent' }, 'Questions'), content),
        h(
          'div',
          { class: 'row', style: 'margin-top:10px' },
          h('button', { class: 'btn', type: 'button', onclick: () => send(false) }, 'Check'),
          h('button', { class: 'btn primary', type: 'button', onclick: () => send(true) }, 'Save pack'),
          h('button', { class: 'btn', type: 'button', onclick: () => openEditor(null) }, 'Write questions in the editor instead'),
        ),
        result,
      ),
      h('section', { class: 'card' }, h('h2', {}, `Question packs (${packs.length})`), packList.length ? packList : h('p', { class: 'muted' }, 'None yet.')),
    ),
  );
}

async function openEditor(summary) {
  if (!summary) {
    editor = { id: null, title: 'New pack', questions: [blankQuestion()] };
    return render();
  }
  try {
    const p = await api('GET', `/api/host/packs/${summary.id}`);
    editor = {
      id: p.builtin ? null : p.id,
      title: p.builtin ? `${p.title} (copy)` : p.title,
      questions: p.questions.map((q) => ({ ...q, options: q.options.map((o) => ({ text: o.text, correct: o.correct })) })),
    };
    render();
  } catch (e) {
    toast(e.message);
  }
}

function blankQuestion() {
  return { type: 'multiple_choice', text: '', options: [{ text: '', correct: true }, { text: '', correct: false }, { text: '', correct: false }, { text: '', correct: false }] };
}

function renderEditor() {
  const errBox = h('div');
  const titleInput = h('input', { class: 'text', value: editor.title, maxlength: 100, oninput: (e) => (editor.title = e.target.value) });
  const list = h('div');

  const draw = () => {
    clear(
      list,
      editor.questions.map((q, qi) => {
        const setType = (t) => {
          q.type = t;
          if (t === 'true_false') {
            const trueCorrect = q.options[0]?.text?.toLowerCase() === 'false' ? false : q.options.find((o) => o.correct)?.text?.toLowerCase() !== 'false';
            q.options = [{ text: 'True', correct: trueCorrect }, { text: 'False', correct: !trueCorrect }];
          } else if (t === 'multiple_choice') {
            let seen = false;
            for (const o of q.options) {
              if (o.correct && !seen) seen = true;
              else o.correct = false;
            }
          }
          draw();
        };
        const tf = q.type === 'true_false';
        const opts = q.options.map((o, oi) =>
          h(
            'div',
            { class: `opt-row c${oi}` },
            h('span', { class: 'sw', style: 'width:14px;height:14px;border-radius:4px;background:var(--tile);display:inline-block' }),
            h('input', {
              type: q.type === 'multi_select' ? 'checkbox' : 'radio',
              name: `correct-${qi}`,
              checked: o.correct,
              title: 'Correct answer',
              onchange: (e) => {
                if (q.type === 'multi_select') o.correct = e.target.checked;
                else q.options.forEach((x, xi) => (x.correct = xi === oi));
              },
            }),
            h('input', {
              class: 'text grow',
              value: o.text,
              placeholder: `Answer ${LETTERS[oi]}`,
              maxlength: 200,
              readonly: tf,
              oninput: (e) => (o.text = e.target.value),
            }),
            !tf && q.options.length > 2
              ? h('button', { class: 'btn small', type: 'button', title: 'Remove answer', onclick: () => (q.options.splice(oi, 1), draw()) }, '✕')
              : null,
          ),
        );
        const num = (field, min, max, label) =>
          h(
            'label',
            { class: 'field' },
            label,
            h('input', {
              class: 'text',
              type: 'number',
              min,
              max,
              value: q[field] ?? '',
              placeholder: 'default',
              oninput: (e) => (q[field] = e.target.value === '' ? undefined : Number(e.target.value)),
            }),
          );
        return h(
          'div',
          { class: 'q-edit' },
          h(
            'div',
            { class: 'head' },
            h('strong', {}, `Q${qi + 1}`),
            h(
              'select',
              { class: 'text', style: 'width:auto', onchange: (e) => setType(e.target.value) },
              Object.entries(TYPE_LABELS).map(([v, l]) => h('option', { value: v, selected: q.type === v }, l)),
            ),
            h('span', { class: 'grow' }),
            h('button', { class: 'btn small', type: 'button', disabled: qi === 0, title: 'Move up', onclick: () => (editor.questions.splice(qi - 1, 0, ...editor.questions.splice(qi, 1)), draw()) }, '↑'),
            h(
              'button',
              { class: 'btn small', type: 'button', disabled: qi === editor.questions.length - 1, title: 'Move down', onclick: () => (editor.questions.splice(qi + 1, 0, ...editor.questions.splice(qi, 1)), draw()) },
              '↓',
            ),
            h('button', { class: 'btn small danger', type: 'button', title: 'Delete question', onclick: () => (editor.questions.splice(qi, 1), draw()) }, 'Delete'),
          ),
          h('textarea', { class: 'text', style: 'min-height:60px', placeholder: 'Question', maxlength: 500, oninput: (e) => (q.text = e.target.value) }, q.text),
          h('div', { class: 'opts' }, opts),
          !tf && q.options.length < 6
            ? h('button', { class: 'btn small', type: 'button', style: 'margin-top:6px', onclick: () => (q.options.push({ text: '', correct: false }), draw()) }, '+ Answer')
            : null,
          h(
            'div',
            { class: 'meta' },
            num('timeLimit', 5, 300, 'Time (s)'),
            num('points', 0, 10000, 'Points'),
            h(
              'label',
              { class: 'field' },
              'Speed bonus',
              h(
                'select',
                {
                  class: 'text',
                  onchange: (e) => (q.speedBonus = e.target.value === '' ? undefined : e.target.value === 'on'),
                },
                h('option', { value: '', selected: q.speedBonus === undefined || q.speedBonus === null }, 'Default'),
                h('option', { value: 'on', selected: q.speedBonus === true }, 'On'),
                h('option', { value: 'off', selected: q.speedBonus === false }, 'Off'),
              ),
            ),
            h('label', { class: 'field' }, 'Category', h('input', { class: 'text', value: q.category ?? '', maxlength: 60, oninput: (e) => (q.category = e.target.value || undefined) })),
            h('label', { class: 'field' }, 'Image URL', h('input', { class: 'text', value: q.image ?? '', placeholder: 'https://…', oninput: (e) => (q.image = e.target.value || undefined) })),
          ),
        );
      }),
    );
  };
  draw();

  const save = async () => {
    const body = {
      title: editor.title,
      questions: editor.questions.map((q) => ({ ...q, options: q.options.map((o) => ({ text: o.text, correct: Boolean(o.correct) })) })),
    };
    try {
      const r = editor.id ? await api('PUT', `/api/host/packs/${editor.id}`, body) : await api('POST', '/api/host/packs', body);
      toast(`Saved "${r.title}"`, true);
      editor = null;
      await loadPacks();
      render();
    } catch (e) {
      const errs = e.data?.errors || [e.message];
      clear(errBox, h('div', { class: 'errors' }, h('strong', {}, 'Not saved:'), h('ul', {}, errs.map((x) => h('li', {}, x)))));
      errBox.scrollIntoView({ behavior: 'smooth' });
    }
  };

  clear(
    containers.body,
    h(
      'section',
      { class: 'card' },
      h('h2', {}, editor.id ? 'Edit pack' : 'New pack'),
      h('div', { class: 'field' }, h('label', {}, 'Title'), titleInput),
      errBox,
      list,
      h(
        'div',
        { class: 'row', style: 'margin-top:12px' },
        h('button', { class: 'btn', type: 'button', onclick: () => (editor.questions.push(blankQuestion()), draw()) }, '+ Question'),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn', type: 'button', onclick: () => confirm('Discard changes?') && ((editor = null), render()) }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Save pack'),
      ),
    ),
  );
}

// ---------------------------------------------------------------- settings tab
async function loadSettings() {
  try {
    settings = await api('GET', '/api/host/settings');
    if (tab === 'settings') renderSettings();
  } catch (e) {
    toast(e.message);
  }
}

function renderSettings() {
  if (!containers.body?.isConnected) return;
  if (!settings) return clear(containers.body, h('p', { class: 'muted' }, 'Loading…'));
  const s = structuredClone(settings);
  const input = (attrs, get, set) => h('input', { class: 'text', ...attrs, value: get() ?? '', oninput: (e) => set(e.target.value) });
  const checkbox = (label, get, set) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: get(), onchange: (e) => set(e.target.checked) }), label);

  const save = async () => {
    try {
      const body = {
        title: s.title,
        publicUrl: s.publicUrl,
        rules: {
          ...s.rules,
          timeLimit: Number(s.rules.timeLimit),
          points: Number(s.rules.points),
          leaderboardEvery: Number(s.rules.leaderboardEvery),
        },
      };
      settings = await api('PUT', '/api/host/settings', body);
      toast('Settings saved', true);
      renderSettings();
    } catch (e) {
      toast(e.message);
    }
  };

  const newPw = h('input', { class: 'text', type: 'password', autocomplete: 'new-password', minlength: 6 });

  clear(
    containers.body,
    settings.persistent
      ? null
      : h('p', { class: 'warn' }, 'Storage is in memory only (DATA_DIR not set or not writable): packs, settings and scores are lost on restart.'),
    h(
      'div',
      { class: 'grid' },
      h(
        'div',
        {},
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'Screen & joining'),
          h(
            'div',
            { class: 'form-grid' },
            h('label', { class: 'field' }, 'Quiz title', input({ maxlength: 60 }, () => s.title, (v) => (s.title = v))),
            h(
              'label',
              { class: 'field' },
              'Game URL for the QR code',
              input({ type: 'url', placeholder: settings.joinUrl || 'auto' }, () => s.publicUrl, (v) => (s.publicUrl = v)),
            ),
          ),
          h('p', { class: 'muted' }, `Players will open: ${settings.publicUrl || settings.joinUrl}. Leave blank to use the address this page was opened with. Guests must be on a network that can reach it.`),
        ),
      ),
      h(
        'div',
        {},
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'Game rules (defaults)'),
          h(
            'div',
            { class: 'form-grid' },
            h('label', { class: 'field' }, 'Seconds per question', input({ type: 'number', min: 5, max: 300 }, () => s.rules.timeLimit, (v) => (s.rules.timeLimit = v))),
            h('label', { class: 'field' }, 'Points per question', input({ type: 'number', min: 0, max: 10000 }, () => s.rules.points, (v) => (s.rules.points = v))),
            h(
              'label',
              { class: 'field' },
              'Leaderboard every N questions (0 = only when I choose)',
              input({ type: 'number', min: 0, max: 50 }, () => s.rules.leaderboardEvery, (v) => (s.rules.leaderboardEvery = v)),
            ),
          ),
          checkbox('⚡ Speed bonus: faster correct answers score more (half to full points)', () => s.rules.speedBonus, (v) => (s.rules.speedBonus = v)),
          checkbox('Close answers as soon as everyone has answered', () => s.rules.lockWhenAllAnswered, (v) => (s.rules.lockWhenAllAnswered = v)),
          checkbox('Reveal automatically when time is up', () => s.rules.autoReveal, (v) => (s.rules.autoReveal = v)),
        ),
        h('button', { class: 'btn primary next-btn', type: 'button', onclick: save }, 'Save settings'),
        h(
          'section',
          { class: 'card', style: 'margin-top:14px' },
          h('h2', {}, 'Host password'),
          settings.passwordFromEnv
            ? h('p', { class: 'muted' }, 'Set by the HOST_PASSWORD environment variable.')
            : h(
                'div',
                { class: 'row' },
                newPw,
                h(
                  'button',
                  {
                    class: 'btn',
                    type: 'button',
                    onclick: async () => {
                      try {
                        await api('POST', '/api/host/password', { password: newPw.value });
                        newPw.value = '';
                        toast('Password changed', true);
                      } catch (e) {
                        toast(e.message);
                      }
                    },
                  },
                  'Change',
                ),
              ),
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------- boot
async function start() {
  const status = await api('GET', '/api/host/status');
  if (!status.authenticated) return authScreen(status.configured);
  settings = null;
  render();
  loadPacks();
  live = subscribe('/api/host/events', (s) => {
    const first = !hv;
    hv = s;
    if (first) return render();
    if (tab === 'game') updateGame();
  });
}

start().catch((e) => clear(app, h('p', { class: 'error center' }, e.message)));
