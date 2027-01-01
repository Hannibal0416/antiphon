import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { autoChat, writes } from '../helpers/autoChat';
import { steps, until } from '../helpers/window';

// Auto with Orchestrator in a whole window: the chat hands jobs over, and their results come into the project.

test('orchestrator: a job that needs another one is on the Runs page, and begins once the other is in', async (t) => {
  const w = await autoChat(t);
  const yes = w.c.workflowTools!.startJobs!([
    { workflow: 'build', title: 'API', request: writes('api.txt', 'the API\n', { until: path.join(w.dir, 'go') }) },
    { workflow: 'build', title: 'Page', request: writes('page.txt', 'the page\n'), waitsFor: ['API'] },
  ]);
  assert.match((await w.answer('yes')).detail, /2\. Page, with \/build, after API/);
  await yes;
  const of = async (title: string) => (await w.runs()).find((r) => r.job?.name === title)!;
  await until(async () => (await of('API')).state === 'working', 'the first one');
  assert.deepEqual([(await of('Page')).state, (await of('Page')).job!.waits], ['queued', ['API']]);
  fs.writeFileSync(path.join(w.dir, 'go'), '');
  await until(() => w.infos().some((x) => /“Page” is done and in your project/.test(x)), `both: ${w.infos().join(' | ')}`, 15_000);
  assert.deepEqual([w.read('api.txt'), w.read('page.txt')], ['the API\n', 'the page\n']);
  assert.ok(fs.existsSync(path.join((await of('Page')).cwd!, 'api.txt')), 'it began with what the first one made');
});

test('orchestrator: a job that is done and works on in the chat is waited for', async (t) => {
  const w = await autoChat(t);
  const yes = w.c.workflowTools!.startJobs!([
    { workflow: 'build', title: 'One', request: writes('one.txt', 'x\n') },
    { workflow: 'build', title: 'Two', request: writes('two.txt', 'x\n', { until: path.join(w.dir, 'go') }) },
  ]);
  await w.answer('yes');
  await yes;
  const one = async () => (await w.runs()).find((r) => r.job?.name === 'One')!;
  await until(async () => (await one()).state === 'done' && !(await one()).talk, 'the first one');
  await w.hub.ask('runs.open', { id: (await one()).id });
  const chat = w.window.chats.all.find((c) => c.session !== w.chat.session)!;
  void chat.conversation.sendText(
    steps(
      { tool: { toolCallId: 'w2', title: 'write', kind: 'edit', write: ['half.txt', 'half\n'] }, unasked: true, quiet: true },
      { until: path.join(w.dir, 'go2') },
      { tool: { toolCallId: 'w3', title: 'write', kind: 'edit', write: ['half.txt', 'whole\n'] }, unasked: true, quiet: true },
    ),
  );
  await until(async () => fs.existsSync(path.join((await one()).cwd!, 'half.txt')), 'the first half');
  fs.writeFileSync(path.join(w.dir, 'go'), '');
  await until(async () => (await w.runs()).every((r) => r.state === 'done'), 'the second one');
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(fs.existsSync(path.join(w.project, 'two.txt')), false);
  fs.writeFileSync(path.join(w.dir, 'go2'), '');
  await until(() => fs.existsSync(path.join(w.project, 'two.txt')), 'the result', 12_000);
  assert.equal(w.read('half.txt'), 'whole\n');
});
