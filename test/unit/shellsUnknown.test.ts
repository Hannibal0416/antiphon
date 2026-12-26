import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runs, shells, tick, until } from '../helpers/shells';

test('background: one whose process is not found is not called finished while it could still run', async (t) => {
  const { s, seen, call } = shells();
  t.after(() => s.closed());
  s.started(call('1', './gradlew build'));
  const child = await runs(t, 'exec sleep 37');
  await until(() => seen.length);
  await s.background('1');
  await assert.rejects(s.stop('1'), /process was not found/);
  await tick(4500);
  assert.deepEqual([s.tasks()[0].status, child.signalCode], ['running', null]);
  child.kill();
  await until(() => seen.at(-1)!.done, 9000);
  assert.equal(seen.at(-1)!.done, 'completed', 'and it was not stopped by the user');
});
