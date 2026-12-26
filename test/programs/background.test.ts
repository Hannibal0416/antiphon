import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { INSTALLED, talkTo, until } from '../helpers/programs';

for (const id of INSTALLED) {
  test(`${id}: a command goes on in the background and is stopped`, async (t) => {
    const { c, dir, words, seen, say } = await talkTo(t, id);
    const file = path.join(dir, 'ended.txt');
    const command = `echo one; sleep 40; echo two > ${file}`;
    const turn = say(words.run(command), words.run('echo quick'));
    await until(() => seen.outputs.length, 'the command is shown');
    assert.equal(c.meta.agent.can.background, true, 'it can be done in this conversation');
    const { id: call } = seen.outputs[0];
    await c.runInBackground(call).catch((err) => assert.fail(`${err.message} ${JSON.stringify(seen)}`));
    await until(() => seen.outputs.some((o) => o.id === call && o.background), 'the background');
    await until(() => seen.calls.some((x) => x.summary.includes('echo quick')), 'the next command');
    await until(
      () => seen.tasks.some((x) => x.kind === 'shell' && x.status === 'running'),
      () => `the agent map ${JSON.stringify([seen.tasks, seen.outputs, seen.results, seen.errors])}`,
      5000,
    );
    await c.stopCommand(call);
    await until(() => seen.outputs.some((o) => o.id === call && o.done), 'the end');
    assert.equal(seen.outputs.filter((o) => o.id === call).at(-1)!.done, 'stopped');
    assert.equal(seen.tasks.find((x) => x.id === call)?.status, 'stopped');
    await turn;
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(seen.errors, []);
  });

  test(`${id}: a command that ends in the background is reported`, async (t) => {
    const { c, words, seen, say } = await talkTo(t, id);
    const turn = say(words.run('echo one; sleep 4; echo two'));
    await until(() => seen.outputs.length, 'the command is shown');
    const { id: call } = seen.outputs[0];
    await c.runInBackground(call);
    await until(() => seen.outputs.some((o) => o.id === call && o.done), 'the end');
    const last = seen.outputs.filter((o) => o.id === call).at(-1)!;
    assert.equal(last.done, 'completed');
    assert.match(last.text, /two/);
    await turn;
  });
}
