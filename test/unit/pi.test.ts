import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { PermissionRequest, SessionOptions } from '@antiphon/core/agents/common/agent';
import { Connection } from '@antiphon/core/agents/acp/connection';
import { piFiles } from '@antiphon/core/agents/pi/files';
import { pi, piAnswer, piNews, piProviders } from '@antiphon/core/agents/pi/pi';
import { readConfig } from '@antiphon/core/config';
import { formatFrontmatter, parseFrontmatter } from '@antiphon/shared/library/frontmatter';

const FAKE = path.resolve('test/helpers/fakePi.mjs');
const config = (piPath = FAKE) => ({ ...readConfig('pi'), piPath });

/** A conversation with a stand-in for Pi, through helpers/pi/bridge.mjs. */
async function talk(t: TestContext, options: Partial<SessionOptions> = {}, yes = true) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-')));
  const asked: PermissionRequest[] = [];
  const s = pi.session(
    { cwd, permissionMode: 'ask', askPermission: async (r: PermissionRequest) => (asked.push(r), { answer: yes ? 'yes' : 'no' }), askQuestions: async () => undefined, ...options } as SessionOptions,
    config(),
  );
  t.after(() => {
    s.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  let said = '';
  const errors: string[] = [];
  s.on('text', (x: string) => (said += x));
  s.on('error', (e: unknown) => errors.push(String(e)));
  await s.start();
  const say = async (text: string) => {
    said = '';
    const end = new Promise<{ error?: string }>((resolve) => s.once('turnEnd', resolve));
    s.send(text);
    const { error } = await end;
    return error ?? said.trim();
  };
  return { s, cwd, asked, errors, say };
}
const call = (name: string, input: object) => `CALL ${name} ${JSON.stringify(input)}`;

test('pi: only what looks at things runs without a question', async (t) => {
  const { cwd, asked, say } = await talk(t);
  for (const input of [call('read', { path: 'a' }), call('bash', { command: 'git status' }), call('grep', { pattern: 'x' })]) assert.match(await say(input), /"allowed":true/);
  assert.equal(asked.length, 0);
  // The name alone says nothing.
  await say(call('my_read', { path: 'a' }));
  await say(call('bash', { command: 'git push' }));
  await say(call('mcp__sea__find', { command: 'a wave' }));
  assert.deepEqual(
    asked.map((a) => [a.action, a.isCommand]),
    [
      ['use my_read', false],
      ['run a shell command', true],
      ['use mcp__sea__find', false],
    ],
  );
  assert.match(asked[2].detail!, /runs: a wave/);
  // It writes where the user was asked about.
  assert.match(await say(call('write', { path: '~/../x/./a.txt', content: 'x' })), new RegExp(`"path":"${path.join(os.homedir(), '../x/a.txt')}"`));
  fs.writeFileSync(path.join(cwd, 'b.txt'), 'one\n');
  assert.match(await say(call('edit', { path: 'b.txt', edits: '[{"oldText":"one","newText":"two"}]' })), new RegExp(`"path":"${cwd}/b.txt"`));
  assert.match(asked[4].detail!, /-one\n\+two/);
});

test('pi: a question names the file that Pi takes, and an odd name ends nothing', async (t) => {
  const { cwd, asked, say } = await talk(t);
  // Pi takes one that looks the same if there is none of this name.
  fs.writeFileSync(path.join(cwd, 'it\u2019s.txt'), 'one\n');
  assert.match(await say(call('edit', { path: "it's.txt", edits: [{ oldText: 'one', newText: 'two' }] })), /"path":"[^"]*it\u2019s\.txt"/);
  assert.match(asked[0].action, /it\u2019s\.txt/);
  assert.match(await say(call('edit', { path: 'none.txt', edits: [{ oldText: 'one', newText: 'two' }] })), /"allowed":false,"reason":"There is no file/);
  for (const odd of ['file://example.com/a.txt', 'file:///tmp/%2Fa', 7]) assert.match(await say(call('read', { path: odd })), /"allowed":true/);
  await say(call('write', { path: 'file:///tmp/%2Fa', content: 'x' }));
  assert.equal(asked.length, 2);
});

test('pi: it is stopped when it goes on without our extension', async (t) => {
  const { s, say } = await talk(t);
  const closed = new Promise((resolve) => s.once('closed', () => resolve(1)));
  assert.match(await say('CALL unasked {}'), /session ended/);
  await closed;
  process.env.FAKE_PI = 'no extension';
  t.after(() => delete process.env.FAKE_PI);
  const other = await talk(t);
  assert.match(await other.say('hello'), /session ended/);
});

test('pi: a no is told to it, and nothing else', async (t) => {
  const { asked, say } = await talk(t, {}, false);
  assert.match(await say(call('bash', { command: 'touch a' })), /"allowed":false,"reason":"The user said no/);
  assert.equal(asked.length, 1);
});

test('pi: a conversation with a part of the tools is refused the others', async (t) => {
  const files = await talk(t, { onlyFiles: true, helper: true });
  fs.writeFileSync(path.join(files.cwd, 'a'), 'x');
  assert.match(await files.say(call('read', { path: 'a' })), /"allowed":true/);
  assert.match(await files.say(call('grep', { pattern: 'a' })), /"allowed":true/);
  fs.symlinkSync(os.tmpdir(), path.join(files.cwd, 'out'));
  for (const path of ['..', '/etc/hosts', 'file:///etc/hosts', 'out', 7]) assert.match(await files.say(call('read', { path })), /not available|no file/);
  fs.symlinkSync('/etc/hosts', path.join(files.cwd, 'it\u2019s'));
  assert.match(await files.say(call('read', { path: "it's" })), /not available/, 'Pi would take the other one');
  for (const other of [call('bash', { command: 'ls' }), call('my_read', { path: 'a' }), call('codemode', {})]) assert.match(await files.say(other), /not available/);
  const none = await talk(t, { noTools: true, helper: true });
  assert.match(await none.say(call('read', { path: 'a' })), /not available/);
  assert.deepEqual([files.asked, none.asked], [[], []]);
});

test('pi: a turn ends as it ended there', async (t) => {
  const { s, say, errors } = await talk(t);
  assert.match(await say('a\u2028b'), /^You said: a\u2028b/, 'which is not the end of a line');
  assert.equal(await say('FAIL too many requests'), 'too many requests');
  const turn = say('WAIT');
  await new Promise((r) => setTimeout(r, 100));
  await s.interrupt();
  assert.equal(await turn, '');
  const early = say('WAIT');
  await s.interrupt();
  assert.equal(await early, '', 'also before it has begun');
  // What the program says between two turns is none, which would never end.
  await say('/warn');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(s.busy, false);
  assert.match(await say('hello'), /a server is missing/);
  // An extension of the user has started this one.
  const own = new Promise<unknown>((resolve) => s.once('turnStart', () => s.once('turnEnd', resolve)));
  await say('/later');
  await own;
  assert.equal(s.busy, false);
  assert.deepEqual(errors, []);
});

test('pi: its models, efforts, commands and context', async (t) => {
  const { s, say } = await talk(t);
  await say('hello');
  const models = await s.supportedModels();
  assert.deepEqual(
    models.map((m) => [m.value, m.label, m.description, m.efforts]),
    [
      ['', 'Default', 'Wave, the default of Pi', ['medium', 'high']],
      ['sea/a/b', 'Wave', 'sea', ['medium', 'high']],
      ['lake/c', 'Still', 'lake', ['medium', 'high']],
    ],
  );
  await s.setEffort('high');
  assert.deepEqual(
    (await s.supportedCommands()).map((c) => c.name),
    ['compact', 'skill:tidy'],
  );
  assert.equal((await s.contextUsage()).percentLeft, 90);
});

test('pi: what was said is read from the branch that is in use, and copies end before a message', async () => {
  const saved = pi.saved(config());
  assert.deepEqual(
    (await saved.history('s1', os.tmpdir())).map((l) => [l.role, l.text]),
    [
      ['user', 'one'],
      ['assistant', 'yes'],
      ['user', 'two'],
    ],
  );
  const [one] = await saved.list(os.tmpdir());
  assert.deepEqual([one.id, one.title, one.folder], ['s9', 'Old one', '/p']);
});

test('pi: what is missing is said', async (t) => {
  await assert.rejects(pi.session({ cwd: os.tmpdir(), permissionMode: 'ask' } as SessionOptions, config('/none/pi')).start(), /Pi is not installed\. Click Pi/);
  process.env.FAKE_PI = 'no models';
  t.after(() => delete process.env.FAKE_PI);
  await assert.rejects(pi.session({ cwd: os.tmpdir(), permissionMode: 'ask' } as SessionOptions, config()).start(), /not signed in to Pi/);
  assert.equal((await pi.account(config('/none/pi'))).state, 'missing');
});

test('pi: who is signed in is read from the list of models', () => {
  assert.deepEqual(piProviders('provider   model   context\nsea   a/b   1M\nsea   c   1M\nlake   d   1M\n'), ['sea', 'lake']);
  assert.deepEqual(piProviders('No models available. Use /login to log into a provider\n  /docs/providers.md'), []);
});

test('pi: news and questions that are not part of the protocol', async () => {
  assert.equal(piNews('session/other', {}), undefined);
  assert.equal(piNews('_antiphon/turn_ended', { error: 'no' })?.failed?.message, 'no');
  const ask = { questions: async () => ({ 'Which?': 'a, b' }), permission: async () => ({ answer: 'no' as const }) };
  const questions = [{ question: 'Which?', multiSelect: true, options: [{ label: 'a' }, { label: 'b' }] }];
  assert.deepEqual(await piAnswer('_antiphon/questions', { questions }, ask), { outcome: 'accepted', answers: { 'Which?': ['a', 'b'] } });
  assert.deepEqual(await piAnswer('_antiphon/plan', { planContent: 'x' }, ask), { outcome: 'cancelled' });
  assert.equal(piAnswer('other', {}, ask), undefined);
});

test('pi: a file of a subagent keeps its tools under the names of both', () => {
  const f = parseFrontmatter('---\nname: a\ndescription: b\ntools: Read, Edit, MultiEdit\n---\nx\n');
  piFiles.writing!(f);
  const text = formatFrontmatter(f);
  assert.match(text, /^tools: read, edit$/m);
  assert.match(text, /^claude-tools: Read, Edit, MultiEdit$/m);
  const back = parseFrontmatter(text);
  piFiles.reading!(back);
  assert.match(formatFrontmatter(back), /^tools: Read, Edit, MultiEdit$/m);
});

test('pi: the program between ends with Pi, and Pi with it', async () => {
  const { command } = (pi.session({ cwd: os.tmpdir(), permissionMode: 'ask' } as SessionOptions, config()) as any).profile;
  assert.equal(command.env.ELECTRON_RUN_AS_NODE, '1');
  const c = new Connection({ request: async () => ({}), notified: () => {}, closed: () => {} });
  await c.open(command, os.tmpdir());
  await c.request('session/new', { cwd: os.tmpdir(), mcpServers: [] });
  await assert.rejects(c.request('no/such', {}), /not supported/);
  const began = Date.now();
  await c.close();
  assert.ok(Date.now() - began < 2000);
});
