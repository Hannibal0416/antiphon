import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { readConfig } from '@antiphon/core/config';
import type { AgentSession } from '@antiphon/core/agents/common/agent';
import { INSTALLED, talkTo, until } from '../helpers/programs';

/** What only OpenCode does in this way, and mostly with our plugin. */
const only = { skip: !INSTALLED.includes('opencode') && "OpenCode isn't installed" };
const call = (name: string, input: object) => `CALL ${name} ${JSON.stringify(input)}`;
const subagent = (prompt: string) => call('subagent', { agent: 'general', description: 'helper', prompt });

test('opencode: the turn lasts until the last subagent has reported', only, async (t) => {
  const { dir, words, seen, say, model } = await talkTo(t, 'opencode');
  const file = path.join(dir, 'late.txt');
  await say(subagent(words.run(`sleep 2; echo late > ${file}`)), subagent(words.run('sleep 1; echo soon')));
  assert.equal(fs.existsSync(file), true);
  assert.deepEqual(
    seen.tasks.map((x) => [x.kind, x.status]),
    [
      ['agent', 'completed'],
      ['agent', 'completed'],
    ],
  );
  assert.match(model.last, /late\.txt/, 'the main agent has its report');
  assert.deepEqual(seen.errors, []);
});

test('opencode: to interrupt it also stops its subagents, and it takes the next message', only, async (t) => {
  const { c, dir, words, seen, say } = await talkTo(t, 'opencode');
  const file = path.join(dir, 'late.txt');
  const turn = say(subagent(words.run(`sleep 4; echo late > ${file}`)), words.run('sleep 20'));
  await until(() => seen.asked.length >= 2 && seen.tasks.some((x) => x.kind === 'agent'), 'both commands');
  await new Promise((r) => setTimeout(r, 500));
  await c.interrupt();
  await turn;
  assert.notEqual(seen.tasks.find((x) => x.kind === 'agent')?.status, 'running');
  assert.match(await say('hello'), /You said: .*hello/s);
  await new Promise((r) => setTimeout(r, 4000));
  assert.equal(fs.existsSync(file), false);
  assert.equal(c.busy, false, 'nothing wakes it');
});

test('opencode: something said in the middle of its work reaches it then', only, async (t) => {
  const { c, words, seen, say, model } = await talkTo(t, 'opencode');
  const turn = say(words.run('sleep 3'), words.run('echo second'));
  await until(() => seen.asked.length, 'the first command');
  await c.sendText('and look at the sea');
  await turn;
  await until(() => !c.busy, 'the end');
  assert.match(model.last, /look at the sea/);
  assert.deepEqual(seen.errors, []);
});

test('opencode: its questions come with their choices', only, async (t) => {
  const { c, say } = await talkTo(t, 'opencode');
  const asked: any[] = [];
  c.on('ask', (q: any) => {
    if (!q) return;
    asked.push(q);
    setImmediate(() => c.answerQuestion(q.id, 'Blue'));
  });
  const options = [
    { label: 'Blue', description: 'like the sea' },
    { label: 'Green', description: 'like a tree' },
  ];
  const answer = await say(call('question', { questions: [{ question: 'Which color do you want?', header: 'Color', options }] }));
  assert.match(JSON.stringify(asked), /Which color do you want\?.*like a tree/s);
  assert.match(answer, /Blue/);
});

test('opencode: each mode asks for what it should', only, async (t) => {
  const { c, dir, words, seen, say } = await talkTo(t, 'opencode');
  const file = path.join(dir, 'a.txt');
  const asked = () => seen.asked.splice(0).length;
  await say(words.run('ls -la'), call('read', { path: dir }));
  assert.equal(asked(), 0, 'it may look');
  await say(words.write(file, 'one\n'), words.run('touch b.txt'));
  assert.equal(asked(), 2);
  await c.setPermissionMode('acceptEdits');
  await say(words.write(file, 'two\n'), words.run('touch c.txt'));
  assert.equal(asked(), 1);
  await c.setPermissionMode('auto');
  await say(words.write(file, 'three\n'), words.run('touch d.txt'));
  assert.equal(asked(), 0);
  await c.setPermissionMode('readOnly');
  await say(words.write(file, 'four\n'));
  await say(words.run('touch e.txt'));
  await say(call('execute', { code: 'return await tools.shell({ command: "touch f.txt" })' }));
  assert.equal(asked(), 0);
  assert.deepEqual([fs.readFileSync(file, 'utf8'), ...fs.readdirSync(dir).filter((f) => f !== '.git')], ['three\n', 'a.txt', 'b.txt', 'c.txt', 'd.txt']);
  await c.setPermissionMode('plan');
  await say(words.write(file, 'five\n'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'three\n');
});

test('opencode: a helper has only the tools that it is given', only, async (t) => {
  const { dir, words } = await talkTo(t, 'opencode');
  fs.writeFileSync(path.join(dir, 'sea.txt'), 'blue as ever\n');
  const ask = async (given: object, text: string) => {
    const s: AgentSession = agents.opencode.session(
      { cwd: dir, permissionMode: 'auto', askPermission: async () => ({ answer: 'yes' }), askQuestions: async () => undefined, helper: true, ...given } as never,
      readConfig('opencode'),
    );
    let said = '';
    const end = new Promise((resolve) => s.once('turnEnd', resolve));
    s.on('text', (x: string) => (said += x));
    s.on('error', (e: unknown) => (said += String(e)));
    await s.start();
    s.send(text);
    await end;
    s.close();
    return said;
  };
  const read = call('read', { path: path.join(dir, 'sea.txt') });
  assert.match(await ask({ onlyFiles: true }, read), /blue as ever/);
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
  t.after(() => fs.rmSync(other, { recursive: true }));
  fs.writeFileSync(path.join(other, 'keys.txt'), 'not for it\n');
  assert.doesNotMatch(await ask({ onlyFiles: true }, call('read', { path: path.join(other, 'keys.txt') })), /not for it/);
  await ask({ onlyFiles: true }, words.run('touch x.txt'));
  assert.doesNotMatch(await ask({ noTools: true }, read), /blue as ever/);
  assert.equal(fs.existsSync(path.join(dir, 'x.txt')), false);
});
