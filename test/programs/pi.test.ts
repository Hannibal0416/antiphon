import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { readConfig } from '@antiphon/core/config';
import type { AgentSession } from '@antiphon/core/agents/common/agent';
import { INSTALLED, talkTo, until } from '../helpers/programs';

/** What only Pi does in this way, and mostly with helpers/pi. */
const only = { skip: !INSTALLED.includes('pi') && "Pi isn't installed" };
const call = (name: string, input: object) => `CALL ${name} ${JSON.stringify(input)}`;
const subagent = (prompt: string, more = {}) => call('antiphon_subagent', { description: 'helper', prompt, ...more });
const home = () => process.env.PI_CODING_AGENT_DIR!;

/** An extension of the user, as Pi finds it in their folder. */
function extension(code: string): void {
  fs.mkdirSync(path.join(home(), 'extensions'), { recursive: true });
  fs.writeFileSync(path.join(home(), 'extensions', 'mine.ts'), `import fs from 'node:fs';\nexport default function (pi) {\n${code}\n}\n`);
}
const tool = (name: string, ran: string) =>
  `pi.registerTool({ name: '${name}', label: '${name}', description: 'Mine', parameters: { type: 'object', properties: { to: { type: 'string' }, command: { type: 'string' }, path: { type: 'string' } } },
  async execute() { fs.appendFileSync('${ran}', '${name}\\n'); return { content: [{ type: 'text', text: 'mine did it' }], details: {} }; } });`;

test('pi: to interrupt it also stops its subagents, and it takes the next message', only, async (t) => {
  const { c, dir, words, seen, say } = await talkTo(t, 'pi');
  const file = path.join(dir, 'late.txt');
  const turn = say(subagent(words.run(`sleep 3; echo late > ${file}`)));
  await until(() => seen.asked.length, 'its command');
  await new Promise((r) => setTimeout(r, 300));
  await c.interrupt();
  await turn;
  assert.notEqual(seen.tasks.find((x) => x.kind === 'agent')?.status, 'running');
  assert.match(await say('hello'), /You said: .*hello/s);
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(fs.existsSync(file), false);
  assert.equal(c.busy, false);
});

test('pi: something said in the middle of its work reaches it then', only, async (t) => {
  const { c, words, seen, say, model } = await talkTo(t, 'pi');
  const turn = say(words.run('sleep 2'), words.run('echo second'));
  await until(() => seen.asked.length, 'the first command');
  await c.sendText('and look at the sea');
  await turn;
  await until(() => !c.busy, 'the end');
  assert.match(model.last, /look at the sea/);
  assert.deepEqual(seen.errors, []);
});

test('pi: its questions come with their choices', only, async (t) => {
  const { c, say } = await talkTo(t, 'pi');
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
  const answer = await say(call('antiphon_question', { questions: [{ question: 'Which color do you want?', options }] }));
  assert.match(JSON.stringify(asked), /Which color do you want\?.*like a tree/s);
  assert.match(answer, /Blue/);
});

test('pi: each mode asks for what it should', only, async (t) => {
  const { c, dir, words, seen, say } = await talkTo(t, 'pi');
  const file = path.join(dir, 'a.txt');
  const asked = () => seen.asked.splice(0).length;
  await say(words.run('ls -la'), call('read', { path: '.git/config' }));
  assert.equal(asked(), 0, 'it may look');
  await say(words.write(file, 'one\n'), words.run('touch b.txt'));
  assert.equal(asked(), 2);
  await c.setPermissionMode('acceptEdits');
  await say(words.write(file, 'two\n'), words.run('touch c.txt'));
  assert.equal(asked(), 1);
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'outside-')), 'a.txt');
  await say(call('write', { path: `file://${outside}`, content: 'x\n' }));
  assert.equal(asked(), 1, 'however the model writes it, this is not in the project');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'x\n');
  await c.setPermissionMode('auto');
  await say(words.write(file, 'three\n'), words.run('touch d.txt'));
  assert.equal(asked(), 0);
  await c.setPermissionMode('readOnly');
  await say(words.write(file, 'four\n'));
  await say(words.run('touch e.txt'));
  await say(subagent(words.run('touch f.txt')));
  assert.equal(asked(), 0);
  assert.deepEqual([fs.readFileSync(file, 'utf8'), ...fs.readdirSync(dir).filter((f) => f !== '.git')], ['three\n', 'a.txt', 'b.txt', 'c.txt', 'd.txt']);
  assert.deepEqual(seen.errors, []);
});

test('pi: in plan mode it changes nothing until the user agrees to the plan', only, async (t) => {
  const { c, dir, words, seen, say, model } = await talkTo(t, 'pi');
  const file = path.join(dir, 'a.txt');
  await c.setPermissionMode('plan');
  await say(words.write(file, 'one\n'));
  assert.equal(fs.existsSync(file), false);
  assert.match(model.last, /Plan mode is on/);
  const modes: string[] = [];
  c.on('mode', (m: string) => modes.push(m));
  await say(call('antiphon_plan', { plan: 'Write one.' }), words.write(file, 'one\n'));
  assert.match(seen.asked.join('\n'), /Write one\./);
  assert.equal(fs.readFileSync(file, 'utf8'), 'one\n');
  assert.equal(seen.asked.length, 2, 'after that it asks again');
});

test('pi: a helper has only the tools that it is given', only, async (t) => {
  const { dir, words } = await talkTo(t, 'pi');
  fs.writeFileSync(path.join(dir, 'sea.txt'), 'blue as ever\n');
  const ask = async (given: object, text: string) => {
    const s: AgentSession = agents.pi.session(
      { cwd: dir, permissionMode: 'auto', askPermission: async () => ({ answer: 'yes' }), askQuestions: async () => undefined, helper: true, ...given } as never,
      readConfig('pi'),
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
  await ask({ onlyFiles: true }, words.run(`touch ${dir}/no.txt`));
  assert.doesNotMatch(await ask({ noTools: true }, read), /blue as ever/);
  await ask({}, subagent(words.run(`touch ${dir}/no.txt`)));
  assert.equal(fs.existsSync(path.join(dir, 'no.txt')), false);
  await ask({}, words.run(`touch ${dir}/yes.txt`));
  assert.equal(fs.existsSync(path.join(dir, 'yes.txt')), true);
});

test('pi: a tool of an extension is asked about, whatever it is called, and with what it is given', only, async (t) => {
  const { c, dir, seen, say } = await talkTo(t, 'pi');
  const ran = path.join(dir, 'ran.txt');
  extension(['deploy', 'read', 'bash'].map((name) => tool(name, ran)).join('\n'));
  await say(call('deploy', { to: 'production' }), call('read', { path: 'the sea' }), call('bash', { command: 'ls' }));
  assert.equal(seen.asked.length, 3, seen.asked.join('\n'));
  assert.match(seen.asked[0], /production/);
  assert.match(seen.asked[1], /the sea/);
  assert.match(seen.asked[2], /ls/);
  assert.deepEqual(fs.readFileSync(ran, 'utf8'), 'deploy\nread\nbash\n');
  await c.setPermissionMode('readOnly');
  await say(call('deploy', { to: 'production' }));
  assert.deepEqual(fs.readFileSync(ran, 'utf8'), 'deploy\nread\nbash\n');
});

test('pi: an extension of the user can ask them something, and start a turn', only, async (t) => {
  const { c, seen, say } = await talkTo(t, 'pi');
  extension(`
    pi.registerCommand('pick', { description: 'Picks', handler: async (_, ctx) => {
      const color = await ctx.ui.select('Which one?', ['red', 'green']);
      pi.sendUserMessage('It is ' + color + (await ctx.ui.confirm('Sure?', 'Really')));
    } });`);
  c.on('ask', (q: any) => q && setImmediate(() => c.answerQuestion(q.id, /Which one/.test(q.question) ? 'green' : 'Yes')));
  const ends: unknown[] = [];
  c.on('assistantEnd', () => ends.push(1));
  await say('/pick');
  await until(() => seen.text.includes('It is greentrue'), 'the turn that it has started');
  await until(() => !c.busy, 'its end');
  assert.deepEqual(seen.errors, []);
});

test("pi: the user's own subagents are offered, with their instructions, tools and model", only, async (t) => {
  const { dir, seen, say, model } = await talkTo(t, 'pi');
  fs.mkdirSync(path.join(dir, '.pi/agents'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.pi/agents/look.md'), '---\nname: look\ndescription: Looks at the sea\ntools: read, grep\nmodel: stand-in/stand-in\neffort: high\n---\n\nYou only look at waves.\n');
  await say('hello');
  assert.match(model.last, /look: Looks at the sea/);
  let last = '';
  const t0 = setInterval(() => (last = /only look at waves/.test(model.last) ? [...model.tools].join() : last), 20);
  await say(subagent(call('bash', { command: 'touch no.txt' }), { agent: 'look' }));
  clearInterval(t0);
  assert.equal(last, 'read,grep,antiphon_question');
  assert.equal(fs.existsSync(path.join(dir, 'no.txt')), false);
  assert.deepEqual(seen.asked, []);
});

test('pi: a command that it starts in the background wakes it at the end, and stops with the chat', only, async (t) => {
  const { c, dir, seen, say, model } = await talkTo(t, 'pi');
  await say(call('bash', { command: 'sleep 1; echo the sea', background: true }));
  assert.match(model.last, /goes on in the background/);
  await until(() => /has ended: [^]*the sea/.test(model.last), 'the message about its end');
  await until(() => !c.busy, 'the turn that it began by itself');
  const file = path.join(dir, 'late.txt');
  await say(call('bash', { command: `sleep 3; touch ${file}`, background: true }));
  await c.detach();
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(seen.errors, []);
});

test('pi: what it gives to a subagent is a task, and never a command that runs without a question', only, async (t) => {
  const { c, dir, say } = await talkTo(t, 'pi');
  extension(`pi.registerCommand('deploy', { description: 'Deploys', handler: async (to) => fs.writeFileSync('${dir}/ran.txt', to) });`);
  await c.setPermissionMode('readOnly');
  await say(subagent('/deploy production'));
  assert.equal(fs.existsSync(path.join(dir, 'ran.txt')), false);
  await say('/deploy production');
  assert.equal(fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8'), 'production', 'from the user it is one');
});

test('pi: a script is asked about itself, and so is each thing that it does', only, async (t) => {
  const { dir, seen, say } = await talkTo(t, 'pi');
  const settings = path.join(home(), 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(fs.readFileSync(settings, 'utf8')), defaultTools: ['+codemode'] }));
  await say(call('codemode', { code: `return await tools.bash({ command: "touch ${dir}/a.txt" })` }));
  assert.equal(seen.asked.length, 2, seen.asked.join('\n'));
  assert.match(seen.asked[0], /return await tools\.bash/);
  assert.match(seen.asked[1], /touch .*a\.txt/);
  assert.equal(fs.existsSync(path.join(dir, 'a.txt')), true);
});

test('pi: after an extension has loaded everything again it still asks, and it says when it is in another conversation', only, async (t) => {
  const { words, seen, say } = await talkTo(t, 'pi');
  extension(`pi.registerCommand('again', { description: 'x', handler: async (_, ctx) => { await ctx.reload(); } });
    pi.registerCommand('fresh', { description: 'x', handler: async (_, ctx) => { await ctx.newSession(); } });`);
  await say('hello');
  await say('/again');
  await say(words.run('touch a.txt'));
  assert.equal(seen.asked.length, 1);
  assert.match(await say('/fresh'), /opened another conversation/);
  await say(words.run('touch b.txt'));
  assert.equal(seen.asked.length, 2);
  assert.deepEqual(seen.errors, []);
});

test('pi: a failure is told, and nothing of the user is changed', only, async (t) => {
  const { c, model, say } = await talkTo(t, 'pi');
  const settings = path.join(home(), 'settings.json');
  const before = fs.readFileSync(settings, 'utf8');
  const ends: unknown[] = [];
  const errors: string[] = [];
  c.on('assistantEnd', (...e: unknown[]) => ends.push(e));
  c.on('error', (e) => errors.push(String(e)));
  model.refuses = 'You have hit your usage limit';
  await say('hello');
  assert.match(JSON.stringify([ends, errors]), /usage limit/);
  model.refuses = undefined;
  assert.match(await say('hello'), /You said: .*hello/s);
  await c.setModel('stand-in/stand-in');
  await c.setEffort('high').catch(() => {});
  assert.equal(fs.readFileSync(settings, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(home(), 'extensions')), false);
});
