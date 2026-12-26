import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { INSTALLED, talkTo, until } from '../helpers/programs';

for (const id of INSTALLED) {
  test(`${id}: one subagent is stopped, and the rest goes on`, async (t) => {
    const { c, dir, words, seen, say } = await talkTo(t, id);
    const file = path.join(dir, 'late.txt');
    let ended = false;
    const turn = say(words.subagent(words.run(`sleep 30; echo late > ${file}`, 10_000)), words.run('echo quick')).then(() => (ended = true));
    const task = () => seen.tasks.find((x) => x.kind === 'agent');
    await until(
      () => task()?.status === 'running' && (id === 'codex' || seen.asked.length),
      () => `the subagent ${JSON.stringify(seen)}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(c.meta.agent.can.stopTasks, true);
    await c.stopTask(task()!.id);
    await until(() => task()?.status !== 'running', 'the end of the subagent');
    assert.equal(ended && !seen.calls.length, false);
    await turn;
    assert.equal(fs.existsSync(file), false);
    assert.ok(seen.calls.some((x) => x.summary.includes('echo quick')) || id === 'antigravity', JSON.stringify(seen));
    assert.deepEqual(seen.errors, []);
  });
}
