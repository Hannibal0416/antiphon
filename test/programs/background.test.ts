import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { processes } from '@antiphon/core/agents/acp/processes';
import { INSTALLED, talkTo, until } from '../helpers/programs';

for (const id of INSTALLED) {
  test(`${id}: a command goes on in the background and is stopped`, async (t) => {
    const { c, dir, words, seen, say } = await talkTo(t, id);
    const file = path.join(dir, 'ended.txt');
    const command = `echo one; sleep 40; echo two > ${file}`;
    const run = words.runBehind ?? words.run;
    const turn = say(run(command), words.run('echo quick'));
    await until(() => seen.outputs.length, 'the command is shown');
    assert.equal(c.meta.agent.can.background, !words.runBehind, 'whether it can be done in this conversation');
    const { id: call } = seen.outputs[0];
    if (!words.runBehind) await c.runInBackground(call).catch((err) => assert.fail(`${err.message} ${JSON.stringify(seen)}`));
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

  test(`${id}: ordinary commands in the background are followed and stopped, whatever their process is called`, async (t) => {
    const { c, dir, words, seen, say } = await talkTo(t, id);
    // Outside its sandbox, as what the user allows. That keeps a process with the whole text otherwise.
    if (id === 'codex') await c.setPermissionMode('auto');
    fs.mkdirSync(path.join(dir, 'app'));
    fs.writeFileSync(path.join(dir, 'app', 'package.json'), '{"scripts":{"dev":"sleep 41"}}');
    const commands = [`cd ${dir} && sleep 42`, 'PORT=1 sleep 43', `cd ${dir}/app && npm run dev`, 'node -e "setInterval(() => {}, 1000)"'];
    const turn = say(...commands.map((x) => (words.runBehind ?? words.run)(x)));
    const ids: string[] = [];
    for (const command of commands) {
      const mine = () => seen.calls.find((x) => x.summary === command)?.id;
      await until(
        () => seen.outputs.some((o) => o.id === mine()),
        () => `${command} ${JSON.stringify([seen.calls, seen.outputs, seen.results])}`,
      );
      ids.push(mine()!);
      // The agent can have moved it by itself.
      if (!words.runBehind && !seen.outputs.some((o) => o.id === mine() && o.background)) await c.runInBackground(mine()!);
    }
    await new Promise((r) => setTimeout(r, 4500));
    const states = () => ids.map((x) => seen.tasks.find((s) => s.id === x)?.status);
    assert.deepEqual(states(), ['running', 'running', 'running', 'running']);
    await Promise.all(ids.map((x) => c.stopCommand(x)));
    await until(
      () => states().every((s) => s === 'stopped'),
      () => `the end ${states()}`,
    );
    await turn;
    const left = (await processes()).map((p) => p.line);
    assert.deepEqual(
      left.filter((l) => l.includes(dir) && /sleep 4|npm run/.test(l)),
      [],
    );
    assert.deepEqual(seen.errors, []);
  });

  test(`${id}: a command that ends in the background is reported`, async (t) => {
    const { c, words, seen, say } = await talkTo(t, id);
    const turn = say((words.runBehind ?? words.run)('echo one; sleep 4; echo two'));
    await until(() => seen.outputs.length, 'the command is shown');
    const { id: call } = seen.outputs[0];
    if (!words.runBehind) await c.runInBackground(call);
    await until(() => seen.outputs.some((o) => o.id === call && o.done), 'the end');
    const last = seen.outputs.filter((o) => o.id === call).at(-1)!;
    assert.equal(last.done, 'completed');
    assert.match(last.text, /two/);
    await turn;
  });
}
