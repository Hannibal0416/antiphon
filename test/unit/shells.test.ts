import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processes, runs as isOf, startedBy } from '@antiphon/core/agents/acp/processes';
import { agentThatRuns, runs, shells, tick, until } from '../helpers/shells';

test('background: an agent without a way of its own is told not to wait, and the process is stopped', async (t) => {
  const { s, seen, told, call } = shells();
  t.after(() => s.closed());
  const command = 'sleep 31; echo "a  b"';
  const child = await runs(t, command);
  s.started(call('1', command));
  await until(() => seen.length);
  assert.deepEqual([seen[0].background, seen[0].text], [false, ''], 'it can be moved before it prints anything');
  await s.background('1');
  assert.match(told[0], /sleep 31[^]*Do not wait/);
  assert.deepEqual([seen.at(-1)!.background, s.tasks()[0].status, s.tasks()[0].kind], [true, 'running', 'shell']);
  await s.stop('1');
  await until(() => child.signalCode);
  await until(() => seen.at(-1)!.done, 9000);
  assert.deepEqual([seen.at(-1)!.done, s.tasks()[0].status], ['stopped', 'stopped']);
  await assert.rejects(s.stop('1'), /already finished/);
});

test('background: a command that outlives its turn is kept, and its end is reported once', async (t) => {
  const { s, seen, call } = shells(undefined, await agentThatRuns(t, 'sleep 32'));
  t.after(() => s.closed());
  s.started(call('1', 'sleep 32'));
  s.started(call('2', 'sleep 33'));
  await s.turnEnded();
  assert.deepEqual(
    seen.map((o) => [o.id, o.background]),
    [['1', true]],
    'the other one has no process any more',
  );
  assert.equal(s.ended({ ...call('1', 'sleep 32'), status: 'failed', printed: 'oh' }), true);
  assert.deepEqual([seen.at(-1)!.done, seen.at(-1)!.text], ['failed', 'oh']);
  const count = seen.length;
  s.ended({ ...call('1', 'sleep 32'), status: 'failed' });
  assert.equal(seen.length, count);
});

test('background: a call that ends in the foreground is an ordinary result', (t) => {
  const { s, call } = shells();
  t.after(() => s.closed());
  s.started(call('1', 'ls'));
  assert.equal(s.ended({ ...call('1', 'ls'), status: 'completed' }), false);
  assert.equal(s.has('1'), false);
});

test('background: a process belongs to a command by its words, also when the shell has turned into its last program', () => {
  const [no, maybe, sure] = [0, 1, 2];
  for (const [line, command, how] of [
    ['/bin/zsh -lc cd app && npm run dev', 'cd app && npm run dev', sure],
    ['sandbox-exec -p (version 1) /bin/zsh -lc "make"', 'make', sure],
    ["/bin/sh -c sleep 34; echo '???2'", "sleep 34; echo 'é\n2'", sure],
    ['npm run dev', 'cd app && npm run dev', maybe],
    ['node /opt/homebrew/bin/npm start', 'PORT=3000 npm start', maybe],
    ['npm exec vite', 'npx vite', maybe],
    ['node -e setInterval(() => {}, 1000)', 'node -e "setInterval(() => {}, 1000)"', maybe],
    ['/opt/x/Python app.py', 'source .venv/bin/activate && python app.py', maybe],
    ['node /x/cmake-server.js', 'make', no],
    ['node /x/mcp-server.js --stdio', 'my-server --stdio', no],
    ['sleep 340', 'sleep 34', no],
    ['git status --porcelain', 'npm test', no],
    ['anything', '', no],
  ] as const)
    assert.equal(isOf(line, command), how, `${line} | ${command}`);
});

test("background: a subagent's command is not taken for the same one of the main agent", async (t) => {
  const { s, call } = shells();
  t.after(() => s.closed());
  s.started(call('theirs', 'sleep 38'), true);
  const theirs = await runs(t, 'sleep 38');
  s.started(call('mine', 'sleep 38'));
  const mine = await runs(t, 'sleep 38');
  await until(() => s.tasks().length === 0 && s.has('mine'));
  assert.equal(s.has('theirs'), false, 'it can only be stopped with its subagent');
  await tick(500);
  await s.stop('mine');
  await until(() => mine.signalCode);
  assert.equal(theirs.signalCode, null);
  assert.equal(s.ended({ ...call('theirs', 'sleep 38'), status: 'completed' }), false);
});

test('background: only what a program started is below it', async (t) => {
  const child = await runs(t, 'sleep 39; echo');
  const all = await processes();
  assert.deepEqual(
    startedBy(all, child.pid!).map((p) => p.line),
    ['sleep 39'],
  );
  const mine = startedBy(all, process.pid).find((p) => p.pid === child.pid);
  assert.ok(mine && Math.abs(Date.now() - mine.since) < 2000, 'by our clock, also where `ps` counts with one that is off');
});
