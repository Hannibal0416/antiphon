import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processes } from '@antiphon/core/agents/acp/processes';
import { runs, shells, tick, until } from '../helpers/shells';

test('background: a command is followed and stopped after its text has changed, and nothing else is', async (t) => {
  const { s, seen, call } = shells();
  t.after(() => s.closed());
  // By itself, only a newer bash turns into the last program. That of macOS stays, with the program below it.
  const commands = ['cd /tmp && exec sleep 35', 'FOO=1 sleep 36', 'cd / && node -e "setInterval(() => {}, 1000)"', 'cd / && sleep 35', 'cd / && sleep 35'];
  const other = await runs(t, 'exec -a cmake-server sleep 60 2>/dev/null || exec sleep 60');
  commands.forEach((c, i) => s.started(call(String(i), c)));
  const children: Awaited<ReturnType<typeof runs>>[] = [];
  for (const c of commands) children.push(await runs(t, c));
  await until(() => seen.length === commands.length);
  assert.doesNotMatch((await processes()).find((p) => p.pid === children[0].pid)!.line, /cd/, 'the shell is gone');
  for (const i of commands.keys()) await s.background(String(i));
  await tick(4500);
  assert.deepEqual(
    s.tasks().map((x) => x.status),
    commands.map(() => 'running'),
  );
  // The last two are the same: only the one that was meant ends.
  for (const i of [0, 1, 2, 4]) await s.stop(String(i));
  await until(() => [0, 1, 2, 4].every((i) => children[i].signalCode));
  assert.deepEqual([children[3].signalCode, other.signalCode], [null, null]);
  await until(() => s.tasks().filter((x) => x.status === 'stopped').length === 4, 9000);
  assert.equal(s.tasks()[3].status, 'running');
});
