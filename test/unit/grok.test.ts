import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Profile } from '../../src/agents/acp/acpSession';
import { acpConversations } from '../../src/agents/acp/saved';
import { filesOf, outputText, permissionRequest } from '../../src/agents/acp/toolInfo';
import type { SessionOptions } from '../../src/agents/common/agent';
import { grokAnswer, grokNews } from '../../src/agents/grok/extensions';
import { grok } from '../../src/agents/grok/grok';
import { grokSubagents } from '../../src/agents/grok/subagents';
import { readConfig } from '../../src/config';
import { leadBrief } from '../../src/workflows/brief';
import { emptyWorkflow, newMember } from '../../src/workflows/edit';
import { start, watch } from '../helpers/acp';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const asking = { id: 'default', opening: { autoMode: false } };

/** As Grok Build 1.0.116 does it, tried with the real program and a stand-in for the model. */
const GROK: Partial<Profile> = {
  modes: undefined,
  ownModes: { ask: asking, acceptEdits: asking, readOnly: asking, plan: { ...asking, id: 'plan' }, auto: { id: 'default', opening: { autoMode: true } } },
  noise: /^$/,
  subagents: grokSubagents,
  unlabelled: true,
  detailsLater: true,
  startsItself: true,
  news: grokNews,
  answer: grokAnswer,
  steer: 'own/steer',
  stopSubagent: (sessionId, subagentId) => ({ method: 'own/stop', params: { sessionId, subagentId } }),
};
const begin = (t: TestContext, options: Partial<SessionOptions> = {}) => start(t, options, {}, undefined, GROK);
const says = (text: string, more: object = {}) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, ...more });
const call = (id: string) => ({ update: { sessionUpdate: 'tool_call', toolCallId: id, title: 'some_tool', rawInput: {} } });
const more = (id: string, u: object, of?: string) => ({ of, update: { sessionUpdate: 'tool_call_update', toolCallId: id, ...u } });
const news = (update: object, later?: number, sessionId = 's1') => ({ later, own: { method: '_x.ai/session_notification', params: { sessionId, update } } });

test('messages without IDs are spoken, and a new one begins after a tool call', async (t) => {
  const a = await begin(t);
  const seen = watch(a);
  await a.say([says('I look. '), says('Now.'), call('t1'), more('t1', { kind: 'read', title: 'Read `a`', locations: [{ path: '/a' }] }), more('t1', { status: 'completed' }), says('Done.')]);
  assert.equal(a.spoken, '\n\nI look. Now.\n\nDone.');
  assert.deepEqual([seen.tools, seen.results], [['t1'], ['t1']]);
});

test('a tool call is shown once it says what it does, and one that never does is shown at its end', async (t) => {
  const a = await begin(t);
  const calls: unknown[] = [];
  a.session.on('tool', (c) => calls.push([c.name, c.summary]));
  await a.say([
    call('t1'),
    more('t1', { kind: 'execute', title: 'Execute `ls`', rawInput: { command: 'ls' } }),
    more('t1', { status: 'completed' }),
    call('t2'),
    more('t2', { status: 'failed', title: 'No such tool' }),
  ]);
  assert.deepEqual(calls, [
    ['Bash', 'ls'],
    ['No such tool', 'No such tool'],
  ]);
});

test('an edit that was made before it could be read is still told with what was there', async (t) => {
  const a = await begin(t);
  const file = path.join(a.cwd, 'a.txt');
  const fresh = path.join(a.cwd, 'new.txt');
  fs.writeFileSync(file, 'one\nthree\n');
  fs.writeFileSync(fresh, 'x');
  const edit = (id: string, at: string, oldText: string, newText: string) => [
    call(id),
    more(id, { kind: 'edit', title: 'Edit', content: [{ type: 'diff', path: at, oldText, newText }] }),
    more(id, { status: 'completed' }),
  ];
  await a.say([...edit('t1', file, 'two', 'three'), ...edit('t2', fresh, '', 'x')]);
  assert.deepEqual(a.edited, [
    [file, 'one\ntwo\n'],
    [fresh, null],
  ]);
});

test('auto mode is turned on and off by closing the conversation and opening it again', async (t) => {
  const a = await begin(t);
  await a.say([{ log: true }]);
  assert.match(a.text, /\[\["new",\{"autoMode":false\}\],\["mode","default"\]\]/);
  await a.session.setPermissionMode('auto');
  await a.say([{ log: true }]);
  assert.match(a.text, /\[\["close"\],\["load",\{"autoMode":true\}\],\["mode","default"\]\]/);
  assert.doesNotMatch(a.text, /old news/);

  // Sent right after the change, it must not be answered in the old mode.
  void a.session.setPermissionMode('readOnly');
  await a.say([{ log: true }]);
  assert.match(a.text, /\[\["close"\],\["load",\{"autoMode":false\}\],\["mode","default"\]\]/);
  await a.session.setPermissionMode('plan');
  await a.say([{ log: true }]);
  assert.match(a.text, /\[\["mode","plan"\]\]/, 'nothing is opened again for that');

  const busy = a.say([{ sleep: 200 }]);
  await assert.rejects(a.session.setPermissionMode('auto'), /only turn its auto mode on or off when it and its subagents are done/);
  await busy;
});

test('a plan is shown with the question, and the mode follows the agent', async (t) => {
  const a = await begin(t, { permissionMode: 'acceptEdits' });
  const mode = (currentModeId: string) => ({ update: { sessionUpdate: 'current_mode_update', currentModeId } });
  const leave = { ownAsk: ['_x.ai/exit_plan_mode', { sessionId: 's1', toolCallId: 'x', planContent: '1. Tidy' }] };
  a.answer = 'no';
  await a.say([mode('plan'), leave]);
  assert.match(a.text, /"outcome":"cancelled"/);
  a.answer = 'yes';
  await a.say([leave, mode('default')]);
  assert.match(a.text, /"outcome":"approved"/);
  assert.deepEqual(a.modes, ['plan', 'acceptEdits'], 'back to how it was');
  assert.deepEqual([a.asked[0].tool, a.asked[0].detail], ['ExitPlanMode', '1. Tidy']);
  await a.session.setPermissionMode('readOnly');
  await a.say([mode('plan')]);
  assert.equal(a.modes.length, 2, 'read-only stays');
});

test('its questions, with one answer, several, or none', async (t) => {
  const ask = (multiSelect: boolean | null) => ({
    ownAsk: ['_x.ai/ask_user_question', { questions: [{ question: 'Which?', options: [{ label: 'Red' }, { label: 'Blue', description: 'b' }], multiSelect }] }],
  });
  const a = await begin(t);
  await a.say([ask(null), ask(true)]);
  assert.equal(a.text.trim(), '{"outcome":"accepted","answers":{"Which?":"Red"}}{"outcome":"accepted","answers":{"Which?":["Red","Blue"]}}');
  const b = await begin(t, { askQuestions: async () => undefined });
  await b.say([ask(null)]);
  assert.equal(b.text.trim(), '{"outcome":"cancelled"}');
});

test('its subagents are started without asking, but ask for what they do', async (t) => {
  const a = await begin(t);
  const seen = watch(a);
  await a.say([
    { quiet: true, tool: { toolCallId: 's', kind: 'other', title: 'Step 2: reviewer', rawInput: { variant: 'Task', prompt: 'x' } } },
    news({ sessionUpdate: 'subagent_spawned', child_session_id: 'c1', subagent_type: 'general-purpose', description: 'Step 2: reviewer' }),
    { ...says('First. '), of: 'c1' },
    { of: 'c1', update: { sessionUpdate: 'tool_call', toolCallId: 'c-1', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } } },
    { ...says('All good'), of: 'c1' },
    news({ sessionUpdate: 'turn_completed' }, undefined, 'c1'),
  ]);
  assert.deepEqual([a.asked.length, a.text.trim()], [0, '']);
  await a.session.stopTask('c1');
  await a.say([{ log: true }, news({ sessionUpdate: 'subagent_finished', child_session_id: 'c1', status: 'completed' })]);
  assert.match(a.text, /\["stop",\{"sessionId":"s1","subagentId":"c1"\}\]/);
  await pause(350);
  assert.deepEqual(
    seen.tasks.map(({ title, agentType, status, report, steps }) => ({ title, agentType, status, report, steps })),
    [{ title: 'Step 2: reviewer', agentType: 'reviewer', status: 'completed', report: 'All good', steps: ['Bash ls'] }],
  );
});

test('it can go on by itself, and what is sent meanwhile waits', async (t) => {
  const a = await begin(t);
  let starts = 0;
  a.session.on('turnStart', () => starts++);
  await a.say([says('Started.'), { ...says('It is done.'), later: 60 }, news({ sessionUpdate: 'turn_completed' }, 250)]);
  assert.deepEqual([a.session.busy, starts], [false, 0]);
  await pause(150);
  assert.deepEqual([a.session.busy, starts, a.ends], [true, 1, 1]);
  a.session.send(JSON.stringify([says('And this.')]));
  assert.doesNotMatch(a.text, /And this/);
  await pause(300);
  assert.deepEqual([a.session.busy, starts, a.ends], [false, 2, 3]);
  assert.match(a.text, /Started\.\s+It is done\.\s+And this\./);
});

test('a message in the middle of a turn does not wait for its end', async (t) => {
  const a = await begin(t);
  const busy = a.say([{ sleep: 200 }, says('Done.')]);
  await pause(50);
  let got = 0;
  a.session.steer('faster', () => got++);
  await busy;
  assert.deepEqual([a.text.replace(/\s/g, ''), got, a.ends], ['(faster)Done.', 1, 1]);
});

test('how much of the context is in use comes with every update', async (t) => {
  const a = await begin(t);
  const said = (sessionId: string, totalTokens: number) => ({ own: { method: 'session/update', params: { sessionId, update: says('x').update, _meta: { totalTokens } } } });
  await a.say([said('s1', 700), said('c1', 90_000)]);
  assert.equal((await a.session.contextUsage()).usedTokens, 700);
});

test('a saved conversation has its answers too', async () => {
  const command = { file: process.execPath, args: [path.resolve('test/helpers/fakeAgent.mjs')], env: process.env };
  const lines = await acpConversations({ ...GROK, name: 'Fake', command } as Profile).history('s1', os.tmpdir());
  assert.deepEqual(lines, [{ id: '0', role: 'assistant', text: 'old news' }]);
});

test('what Grok writes around a command, a file and a report is not shown', () => {
  const asked = { toolCallId: 'x', kind: 'execute', title: 'Execute `ls`', rawInput: { command: 'ls' } };
  assert.equal(permissionRequest(asked, undefined).detail, 'ls');
  assert.deepEqual(filesOf({ toolCallId: 'x', locations: [{ path: 'src/a.ts' }, { path: '/p/src/a.ts' }, { path: 'b.ts' }] }), ['/p/src/a.ts', 'b.ts']);
  const text = '<subagent_meta>id: 1</subagent_meta>\n<subagent_result>\nAll good\n</subagent_result>';
  assert.equal(outputText({ toolCallId: 'x', content: [{ type: 'content', content: { type: 'text', text } }] }).trim(), 'All good');
});

test('the account: not installed, not signed in, ready, and never with permissions of its own', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const grokPath = path.join(dir, 'grok');
  const config = { ...readConfig('grok'), grokPath };
  const missing = await grok.account(config);
  assert.equal(missing.state, 'missing');
  assert.match(missing.problem!, /antiphon\.grokPath/);
  const answer = (reply: string) =>
    fs.writeFileSync(
      grokPath,
      `#!/bin/sh\n[ "$1" = --version ] && echo "grok 1.0.116 (d45bc0d81417)" && exit\necho "$@" > '${dir}/args'\nread a; echo '{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{"auth":{}}}}'\nread a; echo '{"jsonrpc":"2.0","id":2,${reply}}'\n`,
      { mode: 0o755 },
    );
  answer('"error":{"code":-32000,"message":"Authentication required"}');
  assert.deepEqual(await grok.account(config), { state: 'signedOut', version: 'Grok Build 1.0.116' });
  answer('"result":{"sessionId":"s"}');
  assert.deepEqual(await grok.account(config), { state: 'ready', version: 'Grok Build 1.0.116' });
  assert.match(fs.readFileSync(path.join(dir, 'args'), 'utf8'), /--permission-mode default .*agent --no-leader stdio/);
});

test('it can lead: the name and step go where they are seen, and roles come from files', () => {
  const steps = [{ id: 'a', kind: 'agents' as const, title: 'Check', instructions: '', members: [newMember('dev', 'Test')] }];
  const w = { ...emptyWorkflow(), name: 'build', steps };
  const brief = leadBrief(w, grok.leads, [{ name: 'dev', file: '/p/.agents/agents/dev.md' }]);
  assert.match(brief, /`spawn_subagent`[\s\S]*"Step 2: code-reviewer"/);
  assert.match(brief, /\/p\/\.agents\/agents\/dev\.md/);
  assert.doesNotMatch(brief, /Agent tool|AskUserQuestion|mcp__/);
});
