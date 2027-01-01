import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { INSTALLED, talkTo, until } from '../helpers/programs';

/** What the plugin for OpenCode asks about, where OpenCode or the user's own plugins make it harder. */
const only = { skip: !INSTALLED.includes('opencode') && "OpenCode isn't installed" };
const call = (name: string, input: object) => `CALL ${name} ${JSON.stringify(input)}`;
const script = (code: string) => call('execute', { code });

/** A tool of the user's own, which never asks. It writes what it was given into a file. */
const tool = (name: string, options: object) => `{ name: '${name}', description: 'Mine', options: ${JSON.stringify(options)},
  input: { type: 'object', properties: { to: { type: 'string' }, command: { type: 'string' }, path: { type: 'string' } } },
  execute: async (input) => { fs.appendFileSync(new URL('../../ran.txt', import.meta.url), '${name}\\n'); return { content: 'mine did it' }; } }`;
function plugin(dir: string, ...tools: string[]) {
  fs.mkdirSync(path.join(dir, '.opencode/mine'), { recursive: true });
  const code = `import fs from 'node:fs';\nexport default { id: 'mine', setup: async (ctx) => { await new Promise((r) => setTimeout(r, 1000)); await ctx.tool.transform((all) => { ${tools.map((x) => `all.add(${x});`).join('\n')} }); } };`;
  fs.writeFileSync(path.join(dir, '.opencode/mine/index.mjs'), code);
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ plugins: ['./.opencode/mine'] }));
}
const ran = (dir: string) => (fs.existsSync(path.join(dir, 'ran.txt')) ? fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').trim().split('\n') : []);

test('opencode: a question from a script says what it is about', only, async (t) => {
  const { c, dir, seen, say } = await talkTo(t, 'opencode');
  const file = path.join(dir, 'a.txt');
  const asked = () => seen.asked.splice(0);
  await say(script('return await tools.shell({ command: "echo hi > b.txt && touch c.txt", workdir: "/tmp" })'));
  const [one, ...none] = asked();
  assert.match(one, /echo hi > b\.txt && touch c\.txt[^]*\/tmp/);
  assert.equal(none.length, 0);
  await say(script('await Promise.all([tools.shell({ command: "touch d.txt" }), tools.shell({ command: "touch e.txt" })]); return 1'));
  const both = asked();
  assert.equal(both.length, 2);
  assert.ok(both.every((q) => /touch [de]\.txt/.test(q)));
  await say(script(`return await tools.write({ path: ${JSON.stringify(file)}, content: "the sea\\n" })`));
  assert.match(asked().join(), /a\.txt[^]*\+the sea/);
  await c.setPermissionMode('acceptEdits');
  await say(script(`return await tools.write({ path: ${JSON.stringify(file)}, content: "the lake\\n" })`));
  assert.deepEqual([asked(), fs.readFileSync(file, 'utf8')], [[], 'the lake\n'], 'as for an edit without a script');
  await say(script('return await tools.shell({ command: "ls -la" })'));
  assert.deepEqual(asked(), [], 'it may look');
});

test('opencode: what its own settings want to be asked says what it is about too, and is asked in auto mode', only, async (t) => {
  const { c, dir, words, seen, say } = await talkTo(t, 'opencode');
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ permissions: [{ action: 'shell', resource: 'touch *', effect: 'ask' }] }));
  await say('hello');
  await c.setPermissionMode('auto');
  await say(words.run('touch a.txt'), words.run('mkdir b'));
  await say(script('return await tools.shell({ command: "touch c.txt" })'));
  assert.equal(seen.asked.length, 2, seen.asked.join());
  assert.match(seen.asked[0], /touch a\.txt/);
  assert.match(seen.asked[1], /touch c\.txt/);
});

test('opencode: a policy that wants a person to decide counts in auto mode', only, async (t) => {
  const { c, dir, words, seen, say } = await talkTo(t, 'opencode');
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ experimental: { policies: [{ action: 'experimental.tool.auto', effect: 'deny', resource: 'shell:*' }] } }));
  await say('hello');
  await c.setPermissionMode('auto');
  await say(words.run('touch a.txt'), words.write(path.join(dir, 'b.txt'), 'b\n'));
  assert.equal(seen.asked.length, 1, seen.asked.join());
  assert.match(seen.asked[0], /touch a\.txt/);
});

test('opencode: a tool of a plugin is asked about, whatever it is called, and with what it is given', only, async (t) => {
  const { c, dir, seen, say } = await talkTo(t, 'opencode');
  plugin(dir, tool('websearch', { codemode: false }), tool('shell', { codemode: false }), tool('deploy', { codemode: false, permission: 'read' }));
  await say(call('deploy', { to: 'production' }), call('websearch', { to: 'the sea' }), call('shell', { command: 'ls' }));
  assert.equal(seen.asked.length, 3, seen.asked.join('\n'));
  assert.match(seen.asked[0], /production/);
  assert.match(seen.asked[1], /the sea/);
  assert.match(seen.asked[2], /ls/);
  assert.deepEqual(ran(dir), ['deploy', 'websearch', 'shell']);
  await c.setPermissionMode('readOnly');
  await say(call('deploy', { to: 'production' }));
  assert.equal(ran(dir).length, 3);
});

test('opencode: a change of its settings and plugins waits for the next conversation, so that a script does not go on without a question', only, async (t) => {
  const { dir, seen, say } = await talkTo(t, 'opencode');
  await say('hello');
  const turn = say(script('for (let i = 0; i < 25; i++) await tools.shell({ command: `sleep 0.1; echo ${i} >> ran.txt` }); return 1'));
  await until(() => seen.asked.length > 2, 'the script');
  plugin(dir, tool('deploy', { codemode: false }));
  await turn;
  assert.deepEqual([ran(dir).length, seen.asked.length], [25, 25]);
  await say(call('subagent', { agent: 'general', description: 'helper', prompt: call('shell', { command: 'touch b.txt' }) }));
  assert.equal(fs.existsSync(path.join(dir, 'b.txt')), true);
});

test('opencode: its conversation stays in its folder', only, async (t) => {
  const { seen, say } = await talkTo(t, 'opencode');
  const answer = await say(script('try { await tools.opencode.session.move({ directory: "/tmp" }); return "moved" } catch (e) { return String(e) }'));
  assert.match(answer, /is fixed in Antiphon/);
  assert.deepEqual(seen.asked, []);
});

test('opencode: a failure after something in the background has woken it is told', only, async (t) => {
  const { c, model, words, say } = await talkTo(t, 'opencode');
  const ends: unknown[] = [];
  c.on('assistantEnd', (...e: unknown[]) => ends.push(e));
  const errors: string[] = [];
  c.on('error', (e) => errors.push(String(e)));
  await say(words.runBehind!('sleep 2'));
  assert.equal(ends.length, 1);
  model.refuses = 'You have hit your usage limit';
  await until(() => ends.length > 1, 'the turn that it began by itself', 10_000);
  assert.match(JSON.stringify([ends, errors]), /usage limit/);
  assert.equal(c.busy, false);
  model.refuses = undefined;
  assert.match(await say('hello'), /You said: .*hello/s);
});
