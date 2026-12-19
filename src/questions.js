import { randomUUID } from 'node:crypto';
import { parseCsv } from './csv.js';

export const TYPES = ['multiple_choice', 'true_false', 'multi_select'];
export const LIMITS = {
  minOptions: 2,
  maxOptions: 6,
  maxOptionLength: 200,
  maxQuestionLength: 500,
  maxQuestions: 500,
  minTime: 5,
  maxTime: 300,
  maxPoints: 10000,
  maxTitleLength: 100,
};

const TYPE_ALIASES = {
  multiple_choice: 'multiple_choice',
  'multiple-choice': 'multiple_choice',
  multiplechoice: 'multiple_choice',
  mc: 'multiple_choice',
  single: 'multiple_choice',
  choice: 'multiple_choice',
  true_false: 'true_false',
  'true-false': 'true_false',
  truefalse: 'true_false',
  tf: 'true_false',
  boolean: 'true_false',
  multi_select: 'multi_select',
  'multi-select': 'multi_select',
  multiselect: 'multi_select',
  multi: 'multi_select',
  multiple: 'multi_select',
  all: 'multi_select',
  'select-all': 'multi_select',
};

export class PackError extends Error {
  constructor(errors) {
    super(`Question pack has ${errors.length} problem(s): ${errors.slice(0, 3).join('; ')}`);
    this.errors = errors;
  }
}

const shortId = () => randomUUID().replace(/-/g, '').slice(0, 12);

export function parseBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (['true', 'yes', 'y', 'on', '1'].includes(s)) return true;
  if (['false', 'no', 'n', 'off', '0'].includes(s)) return false;
  return undefined;
}

function isBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function cleanText(v) {
  return String(v ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function intInRange(v, min, max, label, loc, errors) {
  if (isBlank(v)) return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(/s$/i, ''));
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    errors.push(`${loc}: ${label} must be a whole number from ${min} to ${max} (got "${v}")`);
    return undefined;
  }
  return n;
}

function toList(v) {
  if (isBlank(v)) return [];
  if (Array.isArray(v)) return v.flatMap(toList);
  return String(v)
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
}

const TRUE_WORDS = ['true', 'yes', 't'];
const FALSE_WORDS = ['false', 'no', 'f'];

/**
 * Turns a loosely-shaped question into the canonical form, or records why it cannot.
 * raw: { type, text, correct[], wrong[], options[{text,correct}], tf, timeLimit, points,
 *        speedBonus, category, image, shuffle }
 */
export function normalizeQuestion(raw, loc, errors) {
  const before = errors.length;
  const text = cleanText(raw.text);
  if (!text) errors.push(`${loc}: question text is missing`);
  else if (text.length > LIMITS.maxQuestionLength)
    errors.push(`${loc}: question text is longer than ${LIMITS.maxQuestionLength} characters`);

  let type;
  if (!isBlank(raw.type)) {
    type = TYPE_ALIASES[String(raw.type).trim().toLowerCase()];
    if (!type) errors.push(`${loc}: unknown type "${raw.type}" (use multiple_choice, true_false or multi_select)`);
  }

  let options;
  let explicitOrder = false;
  if (!isBlank(raw.tf)) {
    const v = parseBool(raw.tf);
    if (v === undefined) errors.push(`${loc}: true/false answer must be true or false (got "${raw.tf}")`);
    options = [
      { text: 'True', correct: v === true },
      { text: 'False', correct: v === false },
    ];
    type ??= 'true_false';
    explicitOrder = true;
  } else if (Array.isArray(raw.options) && raw.options.length > 0) {
    explicitOrder = true;
    options = raw.options.map((o, i) => {
      if (typeof o === 'string') return { text: cleanText(o), correct: false };
      const correct = parseBool(o?.correct);
      if (o && !isBlank(o.correct) && correct === undefined)
        errors.push(`${loc}: option ${i + 1} "correct" must be true or false`);
      return { text: cleanText(o?.text ?? o?.answer), correct: correct === true };
    });
  } else {
    options = [
      ...toList(raw.correct).map((t) => ({ text: cleanText(t), correct: true })),
      ...toList(raw.wrong).map((t) => ({ text: cleanText(t), correct: false })),
    ];
  }

  const correctCount = options.filter((o) => o.correct).length;
  const isTrueFalseShape =
    options.length === 2 &&
    options.some((o) => TRUE_WORDS.includes(o.text.toLowerCase())) &&
    options.some((o) => FALSE_WORDS.includes(o.text.toLowerCase()));

  if (!type) {
    if (correctCount > 1) type = 'multi_select';
    else if (isTrueFalseShape) type = 'true_false';
    else type = 'multiple_choice';
  }

  if (type === 'true_false') {
    if (!isTrueFalseShape) {
      errors.push(`${loc}: a true/false question needs exactly the two options True and False`);
    } else {
      const trueOpt = options.find((o) => TRUE_WORDS.includes(o.text.toLowerCase()));
      const falseOpt = options.find((o) => o !== trueOpt);
      options = [
        { text: 'True', correct: trueOpt.correct },
        { text: 'False', correct: falseOpt.correct },
      ];
      explicitOrder = true;
    }
  }

  if (options.length < LIMITS.minOptions)
    errors.push(`${loc}: needs at least ${LIMITS.minOptions} answer options (got ${options.length})`);
  if (options.length > LIMITS.maxOptions)
    errors.push(`${loc}: at most ${LIMITS.maxOptions} answer options are supported (got ${options.length})`);
  options.forEach((o, i) => {
    if (!o.text) errors.push(`${loc}: option ${i + 1} is empty`);
    else if (o.text.length > LIMITS.maxOptionLength)
      errors.push(`${loc}: option ${i + 1} is longer than ${LIMITS.maxOptionLength} characters`);
  });
  const seen = new Set();
  for (const o of options) {
    const k = o.text.toLowerCase();
    if (k && seen.has(k)) errors.push(`${loc}: option "${o.text}" appears twice`);
    seen.add(k);
  }

  const finalCorrect = options.filter((o) => o.correct).length;
  if (finalCorrect === 0) errors.push(`${loc}: no correct answer is marked`);
  else if (type !== 'multi_select' && finalCorrect > 1)
    errors.push(`${loc}: ${type} allows exactly one correct answer (got ${finalCorrect}); use multi_select`);

  const timeLimit = intInRange(raw.timeLimit, LIMITS.minTime, LIMITS.maxTime, 'time', loc, errors);
  const points = intInRange(raw.points, 0, LIMITS.maxPoints, 'points', loc, errors);

  let speedBonus;
  if (!isBlank(raw.speedBonus)) {
    speedBonus = parseBool(raw.speedBonus);
    if (speedBonus === undefined) errors.push(`${loc}: speed must be on or off (got "${raw.speedBonus}")`);
  }
  let shuffle;
  if (!isBlank(raw.shuffle)) {
    shuffle = parseBool(raw.shuffle);
    if (shuffle === undefined) errors.push(`${loc}: shuffle must be on or off (got "${raw.shuffle}")`);
  }

  let image;
  if (!isBlank(raw.image)) {
    image = String(raw.image).trim();
    if (!/^(https?:\/\/|\/(?!\/))\S+$/i.test(image) || image.length > 2000)
      errors.push(`${loc}: image must be an http(s) URL or a site path`);
  }
  const category = isBlank(raw.category) ? undefined : cleanText(raw.category).slice(0, 60);

  if (errors.length > before) return null;

  const q = {
    id: shortId(),
    type,
    text,
    options: options.map((o, i) => ({ id: String.fromCharCode(97 + i), text: o.text, correct: o.correct })),
    // Lists built as "correct then wrong" would always put the answer first, so they
    // shuffle unless the author said otherwise. Explicitly ordered options keep their order.
    shuffle: shuffle ?? (type === 'true_false' ? false : !explicitOrder),
  };
  if (category) q.category = category;
  if (image) q.image = image;
  if (timeLimit !== undefined) q.timeLimit = timeLimit;
  if (points !== undefined) q.points = points;
  if (speedBonus !== undefined) q.speedBonus = speedBonus;
  return q;
}

function pick(obj, ...keys) {
  for (const k of keys) if (obj[k] !== undefined) return obj[k];
  return undefined;
}

function fromJsonQuestion(q) {
  if (!q || typeof q !== 'object' || Array.isArray(q)) return { text: '' };
  return {
    type: q.type,
    text: pick(q, 'question', 'text', 'q'),
    correct: pick(q, 'answers', 'correct', 'answer', 'correctAnswers', 'correct_answers'),
    wrong: pick(q, 'wrong', 'incorrect', 'nonAnswers', 'non_answers', 'wrongAnswers', 'wrong_answers', 'distractors'),
    options: q.options,
    tf: q.tf,
    timeLimit: pick(q, 'timeLimit', 'time_limit', 'time', 'seconds'),
    points: q.points,
    speedBonus: pick(q, 'speedBonus', 'speed_bonus', 'speed'),
    category: q.category,
    image: q.image,
    shuffle: q.shuffle,
  };
}

function withDefaults(raw, defaults) {
  if (!defaults) return raw;
  const out = { ...raw };
  for (const [k, v] of Object.entries(defaults)) if (isBlank(out[k])) out[k] = v;
  return out;
}

export function parseJsonPack(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new PackError([`JSON could not be read: ${e.message}`]);
  }
  const list = Array.isArray(data) ? data : data?.questions;
  if (!Array.isArray(list)) throw new PackError(['JSON must be an array of questions or an object with a "questions" array']);
  const d = Array.isArray(data) ? undefined : data.defaults;
  const defaults = d && typeof d === 'object'
    ? {
        timeLimit: pick(d, 'timeLimit', 'time_limit', 'time'),
        points: d.points,
        speedBonus: pick(d, 'speedBonus', 'speed_bonus', 'speed'),
        category: d.category,
        shuffle: d.shuffle,
      }
    : undefined;
  return {
    title: Array.isArray(data) ? undefined : data.title,
    description: Array.isArray(data) ? undefined : data.description,
    raws: list.map((q, i) => ({ loc: `question ${i + 1}`, raw: withDefaults(fromJsonQuestion(q), defaults) })),
  };
}

export function parseCsvPack(text) {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new PackError(['CSV is empty']);
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const col = (...names) => header.findIndex((h) => names.includes(h));
  const qCol = col('question', 'text', 'q');
  if (qCol < 0) throw new PackError(['CSV header must include a "question" column']);
  const correctCols = header.map((h, i) => (/^(correct|answer|right)(_?\d+|s)?$/.test(h) ? i : -1)).filter((i) => i >= 0);
  const wrongCols = header
    .map((h, i) => (/^(wrong|incorrect|non_?answer|distractor)(_?\d+|s)?$/.test(h) ? i : -1))
    .filter((i) => i >= 0);
  if (correctCols.length === 0) throw new PackError(['CSV header must include a "correct" column']);
  const get = (row, i) => (i >= 0 ? row[i] : undefined);
  const typeCol = col('type', 'format');
  const timeCol = col('time', 'time_limit', 'timelimit', 'seconds');
  const pointsCol = col('points', 'score');
  const speedCol = col('speed', 'speed_bonus', 'speedbonus');
  const catCol = col('category', 'round');
  const imgCol = col('image', 'image_url', 'picture');
  const shuffleCol = col('shuffle');
  return {
    raws: rows.slice(1).map((row, i) => {
      const correct = correctCols.flatMap((c) => toList(row[c]));
      const wrong = wrongCols.flatMap((c) => toList(row[c]));
      const type = get(row, typeCol);
      const isTf = TYPE_ALIASES[String(type ?? '').trim().toLowerCase()] === 'true_false';
      return {
        loc: `row ${i + 2}`,
        raw: {
          type,
          text: row[qCol],
          // A true/false row usually has "true" in correct and nothing else.
          ...(isTf && correct.length === 1 && wrong.length === 0 ? { tf: correct[0] } : { correct, wrong }),
          timeLimit: get(row, timeCol),
          points: get(row, pointsCol),
          speedBonus: get(row, speedCol),
          category: get(row, catCol),
          image: get(row, imgCol),
          shuffle: get(row, shuffleCol),
        },
      };
    }),
  };
}

export function parseTextPack(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const raws = [];
  let title;
  let current = null;
  const errors = [];
  const flush = () => {
    if (current) raws.push(current);
    current = null;
  };
  const KEYS = {
    type: 'type',
    format: 'type',
    time: 'timeLimit',
    seconds: 'timeLimit',
    points: 'points',
    speed: 'speedBonus',
    category: 'category',
    image: 'image',
    shuffle: 'shuffle',
    tf: 'tf',
  };
  lines.forEach((line, idx) => {
    const t = line.trim();
    const n = idx + 1;
    if (!t) return flush();
    if (t.startsWith('#')) return;
    const qm = /^q(?:uestion)?\s*[:.)]\s*(.*)$/i.exec(t);
    if (qm) {
      flush();
      current = { loc: `line ${n}`, raw: { text: qm[1], correct: [], wrong: [] } };
      return;
    }
    const tm = /^title\s*:\s*(.*)$/i.exec(t);
    if (tm && !current && raws.length === 0) {
      title = tm[1];
      return;
    }
    if (!current) {
      errors.push(`line ${n}: expected a line starting with "Q:" before "${t.slice(0, 40)}"`);
      return;
    }
    const am = /^([*+\-])\s*(.*)$/.exec(t);
    if (am) {
      (am[1] === '-' ? current.raw.wrong : current.raw.correct).push(am[2]);
      return;
    }
    const km = /^([a-z_]+)\s*:\s*(.*)$/i.exec(t);
    if (km && KEYS[km[1].toLowerCase()]) {
      current.raw[KEYS[km[1].toLowerCase()]] = km[2];
      return;
    }
    // A wrapped question line continues the question text until the first answer.
    if (current.raw.correct.length === 0 && current.raw.wrong.length === 0) {
      current.raw.text += ` ${t}`;
      return;
    }
    errors.push(`line ${n}: could not understand "${t.slice(0, 40)}" (answers start with * for correct or - for wrong)`);
  });
  flush();
  if (errors.length) throw new PackError(errors);
  return { title, raws };
}

export function detectFormat(text) {
  const t = text.replace(/^\uFEFF/, '').trimStart();
  if (t.startsWith('{') || t.startsWith('[')) return 'json';
  const first = t.split(/\r?\n/, 1)[0].toLowerCase();
  if (/\bquestion\b/.test(first) && /[,;\t]/.test(first) && !/^q(uestion)?\s*[:.)]/.test(first)) return 'csv';
  return 'text';
}

/** Parses pack text in any supported format into { title, description, questions }. */
export function parsePack(text, { format, title: fallbackTitle } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw new PackError(['The question pack is empty']);
  const fmt = !format || format === 'auto' ? detectFormat(text) : format;
  let parsed;
  if (fmt === 'json') parsed = parseJsonPack(text);
  else if (fmt === 'csv') parsed = parseCsvPack(text);
  else if (fmt === 'text') parsed = parseTextPack(text);
  else throw new PackError([`Unknown format "${format}"`]);

  const errors = [];
  if (parsed.raws.length === 0) errors.push('No questions were found');
  if (parsed.raws.length > LIMITS.maxQuestions) errors.push(`At most ${LIMITS.maxQuestions} questions per pack`);
  const questions = parsed.raws.map(({ loc, raw }) => normalizeQuestion(raw, loc, errors)).filter(Boolean);
  if (errors.length) throw new PackError(errors);
  const title = cleanText(parsed.title || fallbackTitle || 'Untitled pack').slice(0, LIMITS.maxTitleLength);
  const description = parsed.description ? cleanText(parsed.description).slice(0, 300) : undefined;
  return { title, description, format: fmt, questions };
}

/** Validates already-canonical questions (from the host editor) and returns fresh copies. */
export function validateQuestions(list) {
  if (!Array.isArray(list)) throw new PackError(['questions must be an array']);
  const errors = [];
  if (list.length === 0) errors.push('No questions were found');
  if (list.length > LIMITS.maxQuestions) errors.push(`At most ${LIMITS.maxQuestions} questions per pack`);
  const out = list
    .map((q, i) => {
      const n = normalizeQuestion(
        {
          type: q?.type,
          text: q?.text,
          options: Array.isArray(q?.options) ? q.options : [],
          timeLimit: q?.timeLimit,
          points: q?.points,
          speedBonus: q?.speedBonus,
          category: q?.category,
          image: q?.image,
          shuffle: q?.shuffle,
        },
        `question ${i + 1}`,
        errors,
      );
      if (n && typeof q?.id === 'string' && /^[a-z0-9]{1,24}$/i.test(q.id)) n.id = q.id;
      return n;
    })
    .filter(Boolean);
  if (errors.length) throw new PackError(errors);
  return out;
}

export function packToCsv(questions) {
  const maxCorrect = Math.max(1, ...questions.map((q) => q.options.filter((o) => o.correct).length));
  const maxWrong = Math.max(1, ...questions.map((q) => q.options.filter((o) => !o.correct).length));
  const header = [
    'type',
    'question',
    ...Array.from({ length: maxCorrect }, (_, i) => (maxCorrect === 1 ? 'correct' : `correct${i + 1}`)),
    ...Array.from({ length: maxWrong }, (_, i) => `wrong${i + 1}`),
    'time',
    'points',
    'speed',
    'category',
    'image',
  ];
  const rows = questions.map((q) => {
    const c = q.options.filter((o) => o.correct).map((o) => o.text);
    const w = q.options.filter((o) => !o.correct).map((o) => o.text);
    return [
      q.type,
      q.text,
      ...Array.from({ length: maxCorrect }, (_, i) => c[i] ?? ''),
      ...Array.from({ length: maxWrong }, (_, i) => w[i] ?? ''),
      q.timeLimit ?? '',
      q.points ?? '',
      q.speedBonus === undefined ? '' : q.speedBonus ? 'on' : 'off',
      q.category ?? '',
      q.image ?? '',
    ];
  });
  return [header, ...rows];
}
