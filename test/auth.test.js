import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HostAuth } from '../src/auth.js';

function makeAuth() {
  let hash = null;
  return new HostAuth({ getStoredHash: () => hash, setStoredHash: async (h) => (hash = h) });
}

test('parallel login guesses cannot exceed the per-IP limit', async () => {
  const auth = await makeAuth().init();
  assert.ok((await auth.setup('correct horse')).ok);
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) => auth.login(i === 19 ? 'correct horse' : `guess${i}`, '10.0.0.9')),
  );
  assert.equal(results.filter((r) => r.status === 401).length, 5);
  assert.equal(results[19].status, 429, 'the correct password is refused once the burst is throttled');
});

test('a global limit applies across addresses', async () => {
  const auth = await makeAuth().init();
  await auth.setup('correct horse');
  for (let i = 0; i < 30; i++) await auth.login('nope', `10.1.0.${i}`);
  assert.equal((await auth.login('correct horse', '10.2.0.1')).status, 429);
});

test('first-run setup can only be claimed once, even concurrently', async () => {
  const auth = await makeAuth().init();
  const [a, b] = await Promise.all([auth.setup('first-pass'), auth.setup('second-pass')]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.ok((await auth.login(a.ok ? 'first-pass' : 'second-pass', 'x')).ok);
});

test('env password wins and cannot be changed in the app', async () => {
  const auth = await new HostAuth({ envPassword: 'from-env', getStoredHash: () => null, setStoredHash: async () => {} }).init();
  assert.ok(auth.isConfigured());
  assert.equal((await auth.setup('another')).status, 409);
  assert.ok((await auth.login('from-env', 'x')).ok);
  assert.equal((await auth.changePassword('newpass1')).status, 409);
});
