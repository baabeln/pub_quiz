import { randomBytes, randomUUID } from 'node:crypto';
import { isCorrect, rankPlayers, scoreAnswer } from './scoring.js';
import { LIMITS, TYPES } from './questions.js';

export const PHASES = ['lobby', 'question', 'locked', 'reveal', 'leaderboard', 'final'];

export const DEFAULT_RULES = Object.freeze({
  timeLimit: 20,
  points: 100,
  speedBonus: false,
  leaderboardEvery: 3,
  autoReveal: false,
  lockWhenAllAnswered: true,
});

export const MAX_PLAYERS = 100;
export const MAX_NAME = 20;
const AUTO_REVEAL_DELAY_MS = 2500;

export class GameError extends Error {
  constructor(message, status = 400, code = 'invalid') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const newId = () => randomUUID().replace(/-/g, '').slice(0, 12);

function shuffleInPlace(arr, rand = Math.random) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function cleanName(name) {
  const s = String(name ?? '')
    .normalize('NFC')
    // Controls and invisible format characters (zero-width joiners, soft hyphens, bidi
    // overrides) would let two names look identical on the TV.
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...s];
  if (chars.length === 0) throw new GameError('Pick a name first');
  if (chars.length > MAX_NAME) throw new GameError(`Names can be at most ${MAX_NAME} characters`);
  return s;
}

// Compatibility-folded and case-folded, so "Ｂｏｂ" and "bob" count as the same name.
const nameKey = (name) => name.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ');

/**
 * The whole contest: players, the run sheet of questions, and the phase machine.
 * Time and timers are injected so tests can drive the clock.
 */
export class Game {
  constructor({
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (t) => clearTimeout(t),
    rules = () => DEFAULT_RULES,
    onChange = () => {},
    random = Math.random,
  } = {}) {
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.rulesSource = rules;
    this.onChange = onChange;
    this.random = random;
    this.timer = null;
    this.connections = new Map();
    this.reset();
  }

  reset() {
    this.contestId = newId();
    this.phase = 'lobby';
    this.questions = [];
    this.packTitles = [];
    this.index = -1;
    this.players = new Map();
    this.tokens = new Map();
    this.answers = new Map();
    this.results = new Map();
    this.startedAt = 0;
    this.endsAt = 0;
    this.prevRanks = new Map();
    this.lastPoints = new Map();
    this.afterLeaderboard = null;
    this.clearTimers();
  }

  rules() {
    return { ...DEFAULT_RULES, ...(this.rulesSource() || {}) };
  }

  changed() {
    this.onChange(this);
  }

  clearTimers() {
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
  }

  get current() {
    return this.index >= 0 ? this.questions[this.index] : null;
  }

  resolved(q) {
    const r = this.rules();
    return {
      timeLimit: q.timeLimit ?? r.timeLimit,
      points: q.points ?? r.points,
      speedBonus: q.speedBonus ?? r.speedBonus,
    };
  }

  // ---- players ---------------------------------------------------------------

  playerByToken(token) {
    if (typeof token !== 'string') return null;
    const id = this.tokens.get(token);
    return id ? this.players.get(id) ?? null : null;
  }

  assertNameFree(name, exceptId) {
    const key = nameKey(name);
    for (const p of this.players.values()) {
      if (p.id !== exceptId && nameKey(p.name) === key) {
        throw new GameError(`"${name}" is already taken — try another name`, 409, 'name-taken');
      }
    }
  }

  join(rawName, token) {
    const name = cleanName(rawName);
    const existing = this.playerByToken(token);
    if (existing) {
      if (existing.name !== name) {
        this.assertNameFree(name, existing.id);
        existing.name = name;
        this.changed();
      }
      return { player: existing, token };
    }
    if (this.players.size >= MAX_PLAYERS) throw new GameError('This game is full', 409, 'full');
    this.assertNameFree(name);
    const player = { id: newId(), name, score: 0, joinedAt: this.now() };
    const newToken = randomBytes(24).toString('base64url');
    this.players.set(player.id, player);
    this.tokens.set(newToken, player.id);
    this.changed();
    return { player, token: newToken };
  }

  removePlayer(id) {
    if (!this.players.delete(id)) return false;
    for (const [t, pid] of this.tokens) if (pid === id) this.tokens.delete(t);
    for (const m of this.answers.values()) m.delete(id);
    this.prevRanks.delete(id);
    this.lastPoints.delete(id);
    this.connections.delete(id);
    this.maybeLockAllAnswered();
    this.changed();
    return true;
  }

  leave(token) {
    const p = this.playerByToken(token);
    if (p) this.removePlayer(p.id);
  }

  kick(id) {
    if (!this.removePlayer(id)) throw new GameError('No such player', 404, 'not-found');
  }

  setConnected(playerId, delta) {
    if (!this.players.has(playerId)) return;
    const n = Math.max(0, (this.connections.get(playerId) || 0) + delta);
    if (n === 0) this.connections.delete(playerId);
    else this.connections.set(playerId, n);
  }

  // ---- run sheet ---------------------------------------------------------------

  load(questions, { shuffleQuestions = false, limit, titles = [] } = {}) {
    if (!['lobby', 'final'].includes(this.phase)) {
      throw new GameError('Finish or end the current game before loading new questions', 409, 'busy');
    }
    if (!Array.isArray(questions) || questions.length === 0) throw new GameError('Choose at least one question');
    let list = questions.map((q) => structuredClone(q));
    if (shuffleQuestions) shuffleInPlace(list, this.random);
    if (Number.isInteger(limit) && limit > 0) list = list.slice(0, limit);
    this.questions = list.map((q) => {
      const options = q.shuffle ? shuffleInPlace([...q.options], this.random) : [...q.options];
      // Option ids follow display position, so an id can never reveal which option was
      // the author's "correct" one before shuffling.
      return {
        ...q,
        id: newId(),
        options: options.map((o, i) => ({ id: String.fromCharCode(97 + i), text: o.text, correct: !!o.correct })),
      };
    });
    this.packTitles = titles;
    this.phase = 'lobby';
    this.index = -1;
    this.answers = new Map();
    this.results = new Map();
    this.afterLeaderboard = null;
    this.clearTimers();
    this.changed();
  }

  updateQuestion(index, patch) {
    const q = this.questions[index];
    if (!q) throw new GameError('No such question', 404, 'not-found');
    if (index <= this.index && this.phase !== 'lobby') {
      throw new GameError('That question has already been asked', 409, 'asked');
    }
    const next = { ...q };
    if ('timeLimit' in patch) {
      if (patch.timeLimit === null) delete next.timeLimit;
      else if (Number.isInteger(patch.timeLimit) && patch.timeLimit >= LIMITS.minTime && patch.timeLimit <= LIMITS.maxTime)
        next.timeLimit = patch.timeLimit;
      else throw new GameError(`Time must be ${LIMITS.minTime}–${LIMITS.maxTime} seconds`);
    }
    if ('points' in patch) {
      if (patch.points === null) delete next.points;
      else if (Number.isInteger(patch.points) && patch.points >= 0 && patch.points <= LIMITS.maxPoints)
        next.points = patch.points;
      else throw new GameError(`Points must be 0–${LIMITS.maxPoints}`);
    }
    if ('speedBonus' in patch) {
      if (patch.speedBonus === null) delete next.speedBonus;
      else if (typeof patch.speedBonus === 'boolean') next.speedBonus = patch.speedBonus;
      else throw new GameError('Speed bonus must be on or off');
    }
    if ('type' in patch && patch.type !== q.type) {
      if (!TYPES.includes(patch.type)) throw new GameError('Unknown question type');
      const correct = q.options.filter((o) => o.correct).length;
      if (patch.type === 'true_false') throw new GameError('Only a True/False question can use that format');
      if (q.type === 'true_false') throw new GameError('A True/False question keeps that format');
      if (patch.type === 'multiple_choice' && correct !== 1) {
        throw new GameError('Multiple choice needs exactly one correct answer; this one has ' + correct);
      }
      next.type = patch.type;
    }
    this.questions[index] = next;
    this.changed();
  }

  // ---- phase machine ----------------------------------------------------------------

  start() {
    if (this.phase !== 'lobby') throw new GameError('The game has already started', 409, 'busy');
    if (this.questions.length === 0) throw new GameError('Load some questions first', 409, 'no-questions');
    this.ask(this.index + 1 < this.questions.length ? this.index + 1 : 0);
  }

  ask(i) {
    const q = this.questions[i];
    if (!q) throw new GameError('No such question', 404, 'not-found');
    this.clearTimers();
    const { timeLimit } = this.resolved(q);
    this.index = i;
    this.phase = 'question';
    this.startedAt = this.now();
    this.endsAt = this.startedAt + timeLimit * 1000;
    this.answers.set(q.id, new Map());
    this.armLockTimer();
    this.changed();
  }

  armLockTimer() {
    this.clearTimers();
    const ms = Math.max(0, this.endsAt - this.now());
    this.timer = this.setTimer(() => {
      this.timer = null;
      if (this.phase === 'question') this.lock();
    }, ms);
  }

  lock() {
    if (this.phase !== 'question') throw new GameError('No question is open', 409, 'not-open');
    this.clearTimers();
    // endsAt is left alone: the speed bonus is measured against the full time limit, so
    // an early lock (everyone answered) must not shrink the window after the fact.
    this.phase = 'locked';
    if (this.rules().autoReveal) {
      this.timer = this.setTimer(() => {
        this.timer = null;
        if (this.phase === 'locked') this.reveal();
      }, AUTO_REVEAL_DELAY_MS);
    }
    this.changed();
  }

  extend(seconds) {
    if (this.phase !== 'question') throw new GameError('No question is open', 409, 'not-open');
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 120) throw new GameError('Extend by 1–120 seconds');
    this.endsAt += seconds * 1000;
    this.armLockTimer();
    this.changed();
  }

  reveal() {
    if (this.phase === 'question') this.lock();
    if (this.phase !== 'locked') throw new GameError('Lock the question before revealing', 409, 'not-locked');
    this.clearTimers();
    const q = this.current;
    const { points, speedBonus } = this.resolved(q);
    const limitMs = Math.max(1, this.endsAt - this.startedAt);
    const answers = this.answers.get(q.id) || new Map();
    this.prevRanks = new Map(rankPlayers([...this.players.values()]).map((p) => [p.id, p.rank]));
    this.lastPoints = new Map();
    const perPlayer = {};
    for (const p of this.players.values()) {
      const a = answers.get(p.id);
      if (!a) {
        this.lastPoints.set(p.id, 0);
        continue;
      }
      const correct = isCorrect(q, a.choice);
      const remainingMs = this.endsAt - a.at;
      const earned = scoreAnswer({ correct, points, speedBonus, remainingMs, limitMs });
      p.score += earned;
      this.lastPoints.set(p.id, earned);
      perPlayer[p.id] = { correct, points: earned, ms: a.at - this.startedAt };
    }
    this.results.set(q.id, perPlayer);
    this.phase = 'reveal';
    this.changed();
  }

  isLast() {
    return this.index >= this.questions.length - 1;
  }

  showLeaderboard() {
    if (this.phase === 'reveal') this.afterLeaderboard = this.isLast() ? 'final' : 'next';
    else if (this.phase === 'lobby' || this.phase === 'final') this.afterLeaderboard = this.phase;
    else throw new GameError('The leaderboard can be shown between questions', 409, 'busy');
    this.clearTimers();
    this.phase = 'leaderboard';
    this.changed();
  }

  finish() {
    this.clearTimers();
    this.phase = 'final';
    this.afterLeaderboard = null;
    this.changed();
  }

  /** The single "Next" button: always the natural next step from wherever we are. */
  next() {
    switch (this.phase) {
      case 'lobby':
        return this.start();
      case 'question':
        return this.lock();
      case 'locked':
        return this.reveal();
      case 'reveal': {
        if (this.isLast()) return this.finish();
        const every = this.rules().leaderboardEvery;
        if (every > 0 && (this.index + 1) % every === 0) return this.showLeaderboard();
        return this.ask(this.index + 1);
      }
      case 'leaderboard': {
        const after = this.afterLeaderboard;
        this.afterLeaderboard = null;
        if (after === 'lobby') {
          this.phase = 'lobby';
          return this.changed();
        }
        if (after === 'final' || this.isLast()) return this.finish();
        return this.ask(this.index + 1);
      }
      case 'final':
        throw new GameError('The game is over — load questions or start a new contest', 409, 'over');
      default:
        throw new GameError('Unknown phase');
    }
  }

  end() {
    if (this.phase === 'final') return;
    this.finish();
  }

  /** Back to the lobby with the same players, scores, and questions ready to replay. */
  backToLobby() {
    if (['question', 'locked'].includes(this.phase)) throw new GameError('Finish the current question first', 409, 'busy');
    this.clearTimers();
    this.phase = 'lobby';
    this.index = -1;
    this.answers = new Map();
    this.results = new Map();
    this.afterLeaderboard = null;
    this.changed();
  }

  resetScores() {
    if (['question', 'locked'].includes(this.phase)) throw new GameError('Finish the current question first', 409, 'busy');
    for (const p of this.players.values()) p.score = 0;
    this.prevRanks = new Map();
    this.lastPoints = new Map();
    this.changed();
  }

  /** A fresh contest: everyone must re-join, which also invalidates every player cookie. */
  newContest() {
    const { questions, packTitles } = this;
    this.reset();
    this.questions = questions;
    this.packTitles = packTitles;
    this.changed();
  }

  answer(playerId, questionId, choice) {
    const p = this.players.get(playerId);
    if (!p) throw new GameError('Join the game first', 401, 'not-joined');
    const q = this.current;
    if (this.phase !== 'question' || !q || q.id !== questionId) {
      throw new GameError('Too late — answers are closed', 409, 'closed');
    }
    if (this.now() >= this.endsAt) {
      this.lock();
      throw new GameError('Too late — answers are closed', 409, 'closed');
    }
    const answers = this.answers.get(q.id);
    if (answers.has(playerId)) throw new GameError('You already answered', 409, 'answered');
    if (!Array.isArray(choice) || choice.length === 0) throw new GameError('Pick an answer');
    const ids = new Set(q.options.map((o) => o.id));
    const unique = [...new Set(choice)];
    if (unique.length !== choice.length || !unique.every((c) => typeof c === 'string' && ids.has(c))) {
      throw new GameError('That is not one of the answers');
    }
    if (q.type !== 'multi_select' && unique.length !== 1) throw new GameError('Pick exactly one answer');
    answers.set(playerId, { choice: unique, at: this.now() });
    this.changed();
    this.maybeLockAllAnswered();
    return true;
  }

  maybeLockAllAnswered() {
    if (this.phase !== 'question' || !this.rules().lockWhenAllAnswered || this.players.size === 0) return;
    const answers = this.answers.get(this.current.id);
    if (answers && answers.size >= this.players.size) this.lock();
  }

  // ---- views -------------------------------------------------------------------------

  standings() {
    return rankPlayers([...this.players.values()]).map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      rank: p.rank,
      prevRank: this.prevRanks.get(p.id) ?? null,
      lastPoints: this.lastPoints.get(p.id) ?? 0,
    }));
  }

  publicQuestion(q) {
    const { timeLimit, points, speedBonus } = this.resolved(q);
    return {
      id: q.id,
      number: this.index + 1,
      total: this.questions.length,
      type: q.type,
      text: q.text,
      category: q.category ?? null,
      image: q.image ?? null,
      options: q.options.map((o) => ({ id: o.id, text: o.text })),
      timeLimit,
      points,
      speedBonus,
    };
  }

  base() {
    return {
      contestId: this.contestId,
      phase: this.phase,
      serverNow: this.now(),
      questionCount: this.questions.length,
      index: this.index,
      playerCount: this.players.size,
    };
  }

  timing() {
    return { startedAt: this.startedAt, endsAt: this.endsAt };
  }

  revealData(q) {
    const answers = this.answers.get(q.id) || new Map();
    const perPlayer = this.results.get(q.id) || {};
    const byOption = Object.fromEntries(q.options.map((o) => [o.id, []]));
    const noAnswer = [];
    for (const p of this.players.values()) {
      const a = answers.get(p.id);
      if (!a) {
        noAnswer.push(p.name);
        continue;
      }
      for (const c of a.choice) byOption[c]?.push(p.name);
    }
    const sortNames = (list) => list.sort((a, b) => a.localeCompare(b));
    const players = [...this.players.values()]
      .filter((p) => perPlayer[p.id])
      .map((p) => ({
        name: p.name,
        choice: answers.get(p.id).choice,
        correct: perPlayer[p.id].correct,
        points: perPlayer[p.id].points,
        ms: perPlayer[p.id].ms,
      }))
      .sort((a, b) => b.points - a.points || a.ms - b.ms);
    return {
      ...this.publicQuestion(q),
      options: q.options.map((o) => ({
        id: o.id,
        text: o.text,
        correct: o.correct,
        names: sortNames(byOption[o.id]),
      })),
      noAnswer: sortNames(noAnswer),
      players,
      correctCount: players.filter((p) => p.correct).length,
    };
  }

  view(role, playerId) {
    if (role === 'host') return this.hostView();
    if (role === 'player') return this.playerView(playerId);
    return this.displayView();
  }

  displayView() {
    const v = { ...this.base(), role: 'display' };
    const q = this.current;
    switch (this.phase) {
      case 'lobby':
        v.players = [...this.players.values()].sort((a, b) => a.joinedAt - b.joinedAt).map((p) => p.name);
        break;
      case 'question':
      case 'locked':
        v.question = this.publicQuestion(q);
        Object.assign(v, this.timing());
        v.answeredCount = this.answers.get(q.id)?.size ?? 0;
        break;
      case 'reveal':
        v.reveal = this.revealData(q);
        break;
      case 'leaderboard':
      case 'final':
        v.standings = this.standings().map(({ id, ...rest }) => rest);
        v.questionsAsked = this.index + 1;
        break;
    }
    return v;
  }

  /**
   * Deliberately carries nothing that could tell a player, or anyone reading their
   * phone, whether an answer was right: no correct flags, no per-question points, and
   * no one else's choices, in any phase. The TV is the only place results appear.
   */
  playerView(playerId) {
    const v = { ...this.base(), role: 'player' };
    const p = playerId ? this.players.get(playerId) : null;
    v.me = p ? { id: p.id, name: p.name } : null;
    const q = this.current;
    if (q && ['question', 'locked', 'reveal'].includes(this.phase)) {
      v.question = this.publicQuestion(q);
      Object.assign(v, this.timing());
      const a = p ? this.answers.get(q.id)?.get(p.id) : null;
      v.myAnswer = a ? a.choice : null;
    }
    if (p && (this.phase === 'leaderboard' || this.phase === 'final')) {
      const s = this.standings().find((x) => x.id === p.id);
      v.me.rank = s.rank;
      v.me.score = s.score;
    }
    return v;
  }

  hostView() {
    const v = { ...this.base(), role: 'host', rules: this.rules(), packTitles: this.packTitles };
    v.players = this.standings().map((s) => ({ ...s, connected: this.connections.has(s.id) }));
    v.questions = this.questions.map((q, i) => ({
      index: i,
      id: q.id,
      type: q.type,
      text: q.text,
      category: q.category ?? null,
      options: q.options,
      timeLimit: q.timeLimit ?? null,
      points: q.points ?? null,
      speedBonus: q.speedBonus ?? null,
      resolved: this.resolved(q),
      asked: i < this.index || (i === this.index && this.phase !== 'lobby'),
    }));
    const q = this.current;
    if (q && ['question', 'locked'].includes(this.phase)) {
      v.question = { ...this.publicQuestion(q), options: q.options };
      Object.assign(v, this.timing());
      const answers = this.answers.get(q.id) || new Map();
      v.answeredCount = answers.size;
      v.waitingOn = [...this.players.values()].filter((p) => !answers.has(p.id)).map((p) => p.name);
    }
    if (q && this.phase === 'reveal') v.reveal = this.revealData(q);
    v.afterLeaderboard = this.afterLeaderboard;
    return v;
  }

  // ---- persistence ----------------------------------------------------------------------

  snapshot() {
    const mapToObj = (m) => Object.fromEntries(m);
    return {
      version: 1,
      contestId: this.contestId,
      phase: this.phase,
      questions: this.questions,
      packTitles: this.packTitles,
      index: this.index,
      players: [...this.players.values()],
      tokens: mapToObj(this.tokens),
      answers: Object.fromEntries([...this.answers].map(([k, m]) => [k, mapToObj(m)])),
      results: mapToObj(this.results),
      startedAt: this.startedAt,
      endsAt: this.endsAt,
      prevRanks: mapToObj(this.prevRanks),
      lastPoints: mapToObj(this.lastPoints),
      afterLeaderboard: this.afterLeaderboard,
    };
  }

  restore(s) {
    if (!s || s.version !== 1 || !PHASES.includes(s.phase)) return false;
    this.reset();
    this.contestId = s.contestId;
    this.phase = s.phase;
    this.questions = s.questions ?? [];
    this.packTitles = s.packTitles ?? [];
    this.index = s.index ?? -1;
    this.players = new Map((s.players ?? []).map((p) => [p.id, p]));
    this.tokens = new Map(Object.entries(s.tokens ?? {}));
    this.answers = new Map(Object.entries(s.answers ?? {}).map(([k, o]) => [k, new Map(Object.entries(o))]));
    this.results = new Map(Object.entries(s.results ?? {}));
    this.startedAt = s.startedAt ?? 0;
    this.endsAt = s.endsAt ?? 0;
    this.prevRanks = new Map(Object.entries(s.prevRanks ?? {}));
    this.lastPoints = new Map(Object.entries(s.lastPoints ?? {}));
    this.afterLeaderboard = s.afterLeaderboard ?? null;
    if (this.phase !== 'lobby' && !this.current) this.phase = 'lobby';
    if (this.phase === 'question') {
      if (this.now() >= this.endsAt) this.lock();
      else this.armLockTimer();
    } else if (this.phase === 'locked' && this.rules().autoReveal) {
      this.timer = this.setTimer(() => {
        this.timer = null;
        if (this.phase === 'locked') this.reveal();
      }, AUTO_REVEAL_DELAY_MS);
    }
    return true;
  }
}
