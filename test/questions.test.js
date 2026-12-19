import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePack, PackError, validateQuestions, detectFormat, packToCsv } from '../src/questions.js';
import { parseCsv, toCsv } from '../src/csv.js';

const errorsOf = (fn) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof PackError, `expected PackError, got ${e}`);
    return e.errors;
  }
  assert.fail('expected a PackError');
};

test('JSON pack with answers and non-answers', () => {
  const pack = parsePack(
    JSON.stringify({
      title: 'Geo',
      defaults: { time: 15, points: 200 },
      questions: [
        { question: 'Capital of France?', answers: ['Paris'], wrong: ['Lyon', 'Nice', 'Lille'], speed: true },
        { question: 'Pick the primes', correct: ['2', '3'], wrong: ['4'], category: 'Maths' },
        { question: 'The sun is a star', tf: true },
        { text: 'Ordered', options: [{ text: 'A' }, { text: 'B', correct: true }] },
      ],
    }),
  );
  assert.equal(pack.title, 'Geo');
  assert.equal(pack.format, 'json');
  const [q1, q2, q3, q4] = pack.questions;
  assert.equal(q1.type, 'multiple_choice');
  assert.equal(q1.timeLimit, 15);
  assert.equal(q1.points, 200);
  assert.equal(q1.speedBonus, true);
  assert.equal(q1.shuffle, true, 'answer lists shuffle so the correct one is not always first');
  assert.deepEqual(q1.options.filter((o) => o.correct).map((o) => o.text), ['Paris']);
  assert.equal(q2.type, 'multi_select');
  assert.equal(q2.category, 'Maths');
  assert.equal(q3.type, 'true_false');
  assert.deepEqual(q3.options.map((o) => [o.text, o.correct]), [['True', true], ['False', false]]);
  assert.equal(q3.shuffle, false);
  assert.equal(q4.shuffle, false, 'explicit option order is kept');
  assert.deepEqual(q4.options.map((o) => o.id), ['a', 'b']);
});

test('bare JSON array is accepted', () => {
  const pack = parsePack('[{"q":"1+1?","answer":"2","incorrect":["3","4"]}]', { title: 'Fallback' });
  assert.equal(pack.title, 'Fallback');
  assert.equal(pack.questions.length, 1);
});

test('CSV pack with wrong1..n columns, pipes, quotes, and semicolons', () => {
  const csv = [
    'type,question,correct,wrong1,wrong2,wrong3,time,points,speed,category',
    ',"Largest planet, by mass?",Jupiter,Saturn,Earth,Mars,25,500,on,Space',
    'multi_select,Which are fruits?,Apple|Tomato,Carrot,,,,,off,',
    'true_false,Water boils at 100C at sea level,true,,,,,,,',
  ].join('\n');
  const pack = parsePack(csv);
  assert.equal(pack.format, 'csv');
  const [a, b, c] = pack.questions;
  assert.equal(a.text, 'Largest planet, by mass?');
  assert.equal(a.options.length, 4);
  assert.equal(a.timeLimit, 25);
  assert.equal(a.speedBonus, true);
  assert.equal(b.type, 'multi_select');
  assert.equal(b.options.filter((o) => o.correct).length, 2);
  assert.equal(b.speedBonus, false);
  assert.equal(c.type, 'true_false');
  assert.equal(c.options.find((o) => o.correct).text, 'True');

  const semi = parsePack('question;correct;wrong\nA?;yes;no\n');
  assert.equal(semi.questions[0].type, 'true_false');
});

test('text pack format', () => {
  const pack = parsePack(`Title: Friday quiz
# comment
Q: What colour is the sky
on a clear day?
* Blue
- Green
- Red
time: 30
speed: on

Q: Dogs are mammals
TF: true

Q: Select the even numbers
* 2
* 4
- 3
points: 300
`);
  assert.equal(pack.title, 'Friday quiz');
  assert.equal(pack.format, 'text');
  assert.equal(pack.questions.length, 3);
  assert.equal(pack.questions[0].text, 'What colour is the sky on a clear day?');
  assert.equal(pack.questions[0].timeLimit, 30);
  assert.equal(pack.questions[1].type, 'true_false');
  assert.equal(pack.questions[2].type, 'multi_select');
  assert.equal(pack.questions[2].points, 300);
});

test('validation errors name their location and reject the pack', () => {
  const errs = errorsOf(() =>
    parsePack(
      JSON.stringify([
        { question: '', answers: ['x'], wrong: ['y'] },
        { question: 'One option', answers: ['x'] },
        { question: 'No correct', options: [{ text: 'a' }, { text: 'b' }] },
        { question: 'Two correct mc', type: 'multiple_choice', answers: ['a', 'b'], wrong: ['c'] },
        { question: 'Dupes', answers: ['a'], wrong: ['A'] },
        { question: 'Bad time', answers: ['a'], wrong: ['b'], time: 2 },
        { question: 'Bad image', answers: ['a'], wrong: ['b'], image: 'javascript:alert(1)' },
        { question: 'Too many', answers: ['1'], wrong: ['2', '3', '4', '5', '6', '7'] },
        { question: 'Bad type', type: 'essay', answers: ['a'], wrong: ['b'] },
      ]),
    ),
  );
  const joined = errs.join('\n');
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) assert.match(joined, new RegExp(`question ${n}:`));
  assert.match(joined, /exactly one correct/);
  assert.match(joined, /appears twice/);
  assert.match(joined, /image/);
});

test('text format reports stray lines', () => {
  const errs = errorsOf(() => parsePack('Q: hi\n* a\n- b\nrandom words here'));
  assert.match(errs[0], /line 4/);
});

test('format detection', () => {
  assert.equal(detectFormat('  [1]'), 'json');
  assert.equal(detectFormat('question,correct\n'), 'csv');
  assert.equal(detectFormat('Q: question, with comma\n* a'), 'text');
});

test('validateQuestions keeps ids and re-validates editor input', () => {
  const [q] = validateQuestions([
    { id: 'abc123', type: 'multi_select', text: 'x', options: [{ text: 'a', correct: true }, { text: 'b', correct: false }] },
  ]);
  assert.equal(q.id, 'abc123');
  assert.equal(q.type, 'multi_select');
  errorsOf(() => validateQuestions([{ text: 'x', options: [{ text: 'a' }, { text: 'b' }] }]));
});

test('CSV round trip and formula neutralising', () => {
  assert.deepEqual(parseCsv('a,"b ""c""",d\r\n1,2,3'), [['a', 'b "c"', 'd'], ['1', '2', '3']]);
  assert.equal(toCsv([['=1+1', 'a,b']]), "'=1+1,\"a,b\"");
  const pack = parsePack('Q: x\n* a\n- b\n- c');
  const again = parsePack(toCsv(packToCsv(pack.questions)));
  assert.equal(again.questions[0].text, 'x');
  assert.equal(again.questions[0].options.length, 3);
});
