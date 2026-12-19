import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, GameError, DEFAULT_RULES } from '../src/game.js';
import { scoreAnswer, rankPlayers, isCorrect } from '../src/scoring.js';
import { parsePack } from '../src/questions.js';

function harness(rules = {}) {
  let t = 1_000_000;
  const timers = [];
  const game = new Game({
    now: () => t,
    setTimer: (fn, ms) => {
      const h = { fn, at: t + ms, done: false };
      timers.push(h);
      return h;
    },
    clearTimer: (h) => {
      if (h) h.done = true;
    },
    rules: () => ({ ...DEFAULT_RULES, ...rules }),
    random: () => 0.42,
  });
  const advance = (ms) => {
    t += ms;
    for (const h of timers) if (!h.done && h.at <= t) {
      h.done = true;
      h.fn();
    }
  };
  return { game, advance, now: () => t };
}

const pack = parsePack(`Q: Capital of France?
* Paris
- Lyon
- Nice

Q: Pick evens
* 2
* 4
- 3

Q: Sky is blue
TF: true

Q: Fourth
* yes
- no
- maybe
`).questions;

const correctIds = (q) => q.options.filter((o) => o.correct).map((o) => o.id);
const wrongId = (q) => q.options.find((o) => !o.correct).id;

const deepKeys = (obj, out = new Set()) => {
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      out.add(k);
      deepKeys(v, out);
    }
  }
  return out;
};

test('scoring', () => {
  assert.equal(scoreAnswer({ correct: false, points: 100, speedBonus: true, remainingMs: 1, limitMs: 2 }), 0);
  assert.equal(scoreAnswer({ correct: true, points: 100, speedBonus: false, remainingMs: 0, limitMs: 20 }), 100);
  assert.equal(scoreAnswer({ correct: true, points: 100, speedBonus: true, remainingMs: 20000, limitMs: 20000 }), 100);
  assert.equal(scoreAnswer({ correct: true, points: 100, speedBonus: true, remainingMs: 10000, limitMs: 20000 }), 75);
  assert.equal(scoreAnswer({ correct: true, points: 100, speedBonus: true, remainingMs: -5, limitMs: 20000 }), 50);
  const q = { options: [{ id: 'a', correct: true }, { id: 'b', correct: true }, { id: 'c', correct: false }] };
  assert.equal(isCorrect(q, ['b', 'a']), true);
  assert.equal(isCorrect(q, ['a']), false, 'multi-select needs every correct option');
  assert.equal(isCorrect(q, ['a', 'b', 'c']), false);
  assert.deepEqual(
    rankPlayers([{ name: 'b', score: 5 }, { name: 'a', score: 5 }, { name: 'c', score: 9 }]).map((p) => [p.name, p.rank]),
    [['c', 1], ['a', 2], ['b', 2]],
  );
});

test('players join with unique names and keep identity via token', () => {
  const { game } = harness();
  const a = game.join('  Alice  ');
  assert.equal(a.player.name, 'Alice');
  assert.throws(() => game.join('alice'), (e) => e instanceof GameError && e.code === 'name-taken');
  assert.throws(() => game.join('   '), GameError);
  assert.throws(() => game.join('x'.repeat(21)), GameError);
  const again = game.join('Alice', a.token);
  assert.equal(again.player.id, a.player.id);
  const renamed = game.join('Ally', a.token);
  assert.equal(renamed.player.id, a.player.id);
  assert.equal(game.players.size, 1);
});

test('full flow: question, answers, timer lock, reveal, leaderboard cadence, final', () => {
  const { game, advance } = harness({ leaderboardEvery: 2, speedBonus: true, points: 100, timeLimit: 10 });
  game.load(pack);
  const alice = game.join('Alice').player;
  const bob = game.join('Bob').player;
  const cat = game.join('Cat').player;

  game.next();
  assert.equal(game.phase, 'question');
  const q1 = game.current;
  advance(2000);
  game.answer(alice.id, q1.id, correctIds(q1));
  advance(3000);
  game.answer(bob.id, q1.id, [wrongId(q1)]);
  assert.throws(() => game.answer(bob.id, q1.id, correctIds(q1)), /already answered/);
  advance(5000);
  assert.equal(game.phase, 'locked', 'timer locks the question');
  assert.throws(() => game.answer(cat.id, q1.id, correctIds(q1)), /closed/);

  game.next();
  assert.equal(game.phase, 'reveal');
  assert.equal(game.players.get(alice.id).score, 90, '8s left of 10 → 90%');
  assert.equal(game.players.get(bob.id).score, 0);
  const reveal = game.displayView().reveal;
  assert.deepEqual(reveal.noAnswer, ['Cat']);
  const wrongOpt = reveal.options.find((o) => o.id === wrongId(q1));
  assert.deepEqual(wrongOpt.names, ['Bob']);
  assert.equal(reveal.correctCount, 1);

  game.next();
  assert.equal(game.phase, 'question', 'no leaderboard after question 1 when every=2');
  const q2 = game.current;
  assert.throws(() => game.answer(alice.id, q2.id, ['zz']), /not one of the answers/);
  game.answer(alice.id, q2.id, correctIds(q2));
  game.answer(bob.id, q2.id, [correctIds(q2)[0]]);
  game.answer(cat.id, q2.id, correctIds(q2));
  assert.equal(game.phase, 'locked', 'locks early once everyone answered');
  game.next();
  game.next();
  assert.equal(game.phase, 'leaderboard', 'leaderboard after every 2nd question');
  const lb = game.displayView().standings;
  assert.equal(lb[0].name, 'Alice');
  assert.equal(lb[0].prevRank, 1);
  assert.ok(lb.every((s) => !('id' in s)));

  game.next();
  assert.equal(game.phase, 'question');
  assert.equal(game.index, 2);
  game.lock();
  game.reveal();
  game.next();
  game.lock();
  game.reveal();
  game.next();
  assert.equal(game.phase, 'final');
  assert.throws(() => game.next(), /over/);
});

test('players never receive correctness, in any phase', () => {
  const { game } = harness({ leaderboardEvery: 1 });
  game.load(pack);
  const alice = game.join('Alice').player;
  const bob = game.join('Bob').player;
  const seen = [];
  const capture = () => {
    seen.push({ phase: game.phase, view: game.playerView(alice.id) });
    seen.push({ phase: game.phase, view: game.playerView(null) });
  };
  capture();
  game.next();
  capture();
  game.answer(alice.id, game.current.id, correctIds(game.current));
  capture();
  game.answer(bob.id, game.current.id, [wrongId(game.current)]);
  capture();
  game.next();
  capture();
  game.next();
  capture();
  game.end();
  capture();
  for (const { phase, view } of seen) {
    const keys = deepKeys(view);
    for (const banned of ['correct', 'points', 'lastPoints', 'names', 'players', 'noAnswer', 'reveal', 'standings']) {
      if (banned === 'points') {
        // `points` exists only as the question's advertised value, never as earned points.
        assert.ok(!view.reveal && !('points' in (view.me ?? {})), `points leaked in ${phase}`);
        continue;
      }
      assert.ok(!keys.has(banned), `player view leaked "${banned}" during ${phase}`);
    }
  }
  const lbView = seen.find((s) => s.phase === 'leaderboard').view;
  assert.equal(typeof lbView.me.rank, 'number');
  const revealView = seen.find((s) => s.phase === 'reveal').view;
  assert.equal(revealView.me.score, undefined, 'no score during reveal');
});

test('display never sees correctness before the reveal', () => {
  const { game } = harness();
  game.load(pack);
  const a = game.join('A').player;
  game.join('B');
  game.next();
  for (const v of [game.displayView()]) assert.ok(!deepKeys(v).has('correct'));
  game.answer(a.id, game.current.id, correctIds(game.current));
  assert.ok(!deepKeys(game.displayView()).has('correct'));
  assert.ok(!deepKeys(game.displayView()).has('names'), 'who-picked-what waits for reveal');
  game.lock();
  assert.ok(!deepKeys(game.displayView()).has('correct'));
  game.reveal();
  assert.ok(deepKeys(game.displayView()).has('correct'));
});

test('option ids are reassigned by position after shuffling', () => {
  const { game } = harness();
  game.load(pack);
  for (const q of game.questions) assert.deepEqual(q.options.map((o) => o.id), q.options.map((_, i) => 'abcdef'[i]));
  const shuffled = game.questions[0];
  assert.notEqual(shuffled.options[0].text, 'Paris', 'deterministic shuffle moved the correct answer');
});

test('extend, auto reveal, end mid-question, kick', () => {
  const { game, advance } = harness({ autoReveal: true, timeLimit: 10 });
  game.load(pack);
  const a = game.join('A').player;
  game.join('B');
  game.next();
  advance(9000);
  game.extend(10);
  advance(5000);
  assert.equal(game.phase, 'question');
  game.kick(a.id);
  assert.equal(game.players.size, 1);
  advance(6000);
  assert.equal(game.phase, 'locked');
  advance(3000);
  assert.equal(game.phase, 'reveal', 'auto reveal after lock');
  game.end();
  assert.equal(game.phase, 'final');
});

test('per-question overrides and format changes', () => {
  const { game } = harness();
  game.load(pack);
  game.updateQuestion(0, { timeLimit: 45, points: 500, speedBonus: true });
  assert.deepEqual(game.resolved(game.questions[0]), { timeLimit: 45, points: 500, speedBonus: true });
  game.updateQuestion(0, { type: 'multi_select' });
  assert.equal(game.questions[0].type, 'multi_select');
  assert.throws(() => game.updateQuestion(1, { type: 'multiple_choice' }), /exactly one correct/);
  assert.throws(() => game.updateQuestion(2, { type: 'multiple_choice' }), /True\/False/);
  assert.throws(() => game.updateQuestion(0, { timeLimit: 1 }), GameError);
  game.updateQuestion(0, { timeLimit: null });
  assert.equal(game.resolved(game.questions[0]).timeLimit, DEFAULT_RULES.timeLimit);
  game.join('A');
  game.next();
  assert.throws(() => game.updateQuestion(0, { points: 1 }), /already been asked/);
  game.updateQuestion(1, { points: 1 });
});

test('ad-hoc leaderboard returns to the flow', () => {
  const { game } = harness({ leaderboardEvery: 0 });
  game.load(pack);
  game.join('A');
  game.showLeaderboard();
  game.next();
  assert.equal(game.phase, 'lobby');
  game.next();
  game.lock();
  game.reveal();
  game.showLeaderboard();
  game.next();
  assert.equal(game.phase, 'question');
  assert.equal(game.index, 1);
});

test('new contest invalidates tokens; reset scores keeps players', () => {
  const { game } = harness();
  game.load(pack);
  const { player, token } = game.join('A');
  player.score = 50;
  game.resetScores();
  assert.equal(game.players.get(player.id).score, 0);
  game.newContest();
  assert.equal(game.playerByToken(token), null);
  assert.equal(game.questions.length, 4, 'questions survive a new contest');
});

test('snapshot and restore, including an expired question', () => {
  const { game, advance, now } = harness({ timeLimit: 10 });
  game.load(pack);
  const { player, token } = game.join('A');
  game.join('B');
  game.next();
  game.answer(player.id, game.current.id, correctIds(game.current));
  const snap = JSON.parse(JSON.stringify(game.snapshot()));

  const h2 = harness({ timeLimit: 10 });
  h2.advance(now() - h2.now() + 3000);
  assert.ok(h2.game.restore(snap));
  assert.equal(h2.game.phase, 'question');
  assert.equal(h2.game.playerByToken(token).name, 'A');
  h2.advance(8000);
  assert.equal(h2.game.phase, 'locked', 'restored timer still fires');
  h2.game.reveal();
  assert.equal(h2.game.players.get(player.id).score, 100);

  const h3 = harness();
  h3.advance(60_000);
  h3.game.restore(snap);
  assert.equal(h3.game.phase, 'locked', 'expired question locks on restore');
  assert.equal(h3.game.restore({ version: 99 }), false);
  advance(1);
});

test('look-alike names are rejected', () => {
  const { game } = harness();
  game.join('Bob');
  for (const fake of ['Bob\u2060', 'B\u00ADob', '\u200BBob', 'Ｂｏｂ', 'BOB ']) {
    assert.throws(() => game.join(fake), (e) => e.code === 'name-taken', JSON.stringify(fake));
  }
  assert.equal(game.join('Zoë').player.name, 'Zoë');
});

test('restore of a locked question re-arms auto reveal', () => {
  const { game } = harness({ autoReveal: false });
  game.load(pack);
  game.join('A');
  game.next();
  game.lock();
  const snap = JSON.parse(JSON.stringify(game.snapshot()));
  const h2 = harness({ autoReveal: true });
  h2.game.restore(snap);
  assert.equal(h2.game.phase, 'locked');
  h2.advance(3000);
  assert.equal(h2.game.phase, 'reveal');
});
