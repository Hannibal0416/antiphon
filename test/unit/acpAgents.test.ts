import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { formQuestions } from '@antiphon/core/agents/acp/form';
import { lineDiff } from '@antiphon/core/agents/acp/lineDiff';
import { outputText, permissionRequest, toolCall, unwrapped } from '@antiphon/core/agents/acp/toolInfo';
import { ANTIGRAVITY_LEADS } from '@antiphon/core/agents/antigravity/leading';
import { antigravity } from '@antiphon/core/agents/antigravity/antigravity';
import { antigravitySubagents } from '@antiphon/core/agents/antigravity/subagents';
import { CODEX_LEADS } from '@antiphon/core/agents/codex/leading';
import { codex } from '@antiphon/core/agents/codex/codex';
import { codexSubagents } from '@antiphon/core/agents/codex/subagents';
import { readConfig } from '@antiphon/core/config';
import { leadBrief } from '@antiphon/shared/workflows/brief';
import { emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { start, watch } from '../helpers/acp';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** As codex-acp 2.17 reports it, tried with the real program. */
const CHILD = 's1:subagent:c1';
const news = (more: object, later?: number) => ({ update: { sessionUpdate: 'subagent_update', sessionId: CHILD, ...more }, later });
const childCall = (later?: number) => ({
  of: CHILD,
  later,
  update: { sessionUpdate: 'tool_call', toolCallId: `c${later}`, kind: 'execute', title: 'ls', status: 'in_progress', rawInput: { command: "/bin/zsh -lc 'ls -a'" } },
});
const childSays = (text: string, later?: number) => ({ of: CHILD, later, update: { sessionUpdate: 'agent_message_chunk', messageId: `m${later}`, content: { type: 'text', text } } });

test("Codex's subagents have sessions of their own, and can go on after the turn", async (t) => {
  const a = await start(t, {}, {}, undefined, { subagents: codexSubagents });
  const seen = watch(a);
  await a.say([
    news({ state: { state: 'idle' } }), // one of long ago
    news({ title: 'Step 2 code reviewer', capabilities: {} }),
    news({ state: { state: 'running' } }),
    childCall(),
    childSays('All '),
    childSays('good'),
    { of: CHILD, update: { sessionUpdate: 'usage_update', used: 900, size: 1000 } },
    { say: 'Started.' },
    childCall(150),
    { of: CHILD, later: 160, update: { sessionUpdate: 'tool_call_update', toolCallId: 'c150', status: 'completed' } },
    childSays('Fine', 170),
    news({ state: { state: 'idle', stopReason: 'end_turn' } }, 200),
  ]);
  await pause(50);
  assert.equal(a.text.trim(), 'Started.');
  await pause(700);
  assert.deepEqual(seen.history.map((l) => l[0].status).slice(0, 1), ['running'], 'the end of the turn is not its end');
  assert.deepEqual(
    seen.tasks.map(({ id, title, agentType, status, report, steps }) => ({ id, title, agentType, status, report, steps })),
    [{ id: CHILD, title: 'Step 2 code reviewer', agentType: 'code-reviewer', status: 'completed', report: 'Fine', steps: ['Bash ls -a', 'Bash ls -a'] }],
  );
  assert.deepEqual([seen.tools, seen.results], [[], []], 'its calls are not in the conversation');
  assert.equal((await a.session.contextUsage()).usedTokens, 0);
  await a.session.stopTask(CHILD);
  await assert.rejects(a.session.stopTask('other'), /can't stop a single task/);
});

test('a question asked in passing can be answered after the turn', async (t) => {
  let answer = (_: Record<string, string>) => {};
  const a = await start(t, {
    askQuestions: (list, signal) => new Promise((resolve) => ((answer = resolve), signal.addEventListener('abort', () => resolve(undefined)), assert.equal(list[0].question, 'Which color?'))),
  });
  const question = { _meta: { codex: { delivery: 'async' } }, message: 'Which color?', requestedSchema: { properties: { q: { type: 'string', title: 'Which color?', oneOf: [{ const: 'Red' }] } } } };
  let starts = 0;
  a.session.on('turnStart', () => starts++);
  await a.say([{ question }, { say: 'I asked.' }]);
  assert.equal(a.session.busy, false);
  a.text = '';
  answer({ 'Which color?': 'Red' });
  await pause(200);
  assert.match(a.text, /Which color\?\\nRed/, 'it is a message of its own');
  assert.equal(starts, 1);
  a.session.send(JSON.stringify([{ question }, { sleep: 300 }]));
  await pause(100);
  answer({ 'Which color?': 'Red' });
  await pause(100);
  assert.match(a.text, /<accept>/, 'while it works, it gets the answer itself');
  await pause(300);
  await a.say([{ question }, { say: 'I asked.' }]);
  await a.session.interrupt();
  await pause(100);
  assert.equal(starts, 1, 'a stop also ends the question');
});

test('options with other names, in groups, or not there at all', async (t) => {
  const a = await start(t, { effort: 'high' }, { FAKE_EFFORT: 'thought_level', FAKE_GROUPS: '1' });
  const models = await a.session.supportedModels();
  assert.deepEqual(
    [models.map((m) => m.value), models[0].efforts],
    [
      ['', 'auto', 'big-sonnet'],
      ['low', 'high'],
    ],
  );
  await a.session.setEffort('');
  await a.session.setModel('sonnet');
  await assert.rejects(a.session.setEffort('max'), /no such effort/);
  const modes = { mode: 'agent' };
  const limited = await start(t, { permissionMode: 'auto' }, {}, undefined, { modes: { ask: modes, acceptEdits: modes, readOnly: modes, plan: modes, auto: { mode: 'reviewed' } } });
  await pause(20);
  assert.deepEqual(limited.modes, ['ask'], 'starts anyway, and the panel shows the mode it has');
  await assert.rejects(limited.session.setPermissionMode('auto'), /doesn't offer this mode/);
});

test('commands in a shell of their own are shown as they are', () => {
  for (const [given, shown] of [
    ["/bin/zsh -lc 'echo hi > a.txt'", 'echo hi > a.txt'],
    [String.raw`/bin/zsh -lc "echo 'it' \"" '$HOME'`, undefined],
    [String.raw`/bin/zsh -lc "echo 'it' \""'$HOME"; rg x . | head -2'`, `echo 'it' "$HOME"; rg x . | head -2`],
    ['/bin/bash -lc ls', 'ls'],
    ['/bin/zsh -lc "echo $HOME"', undefined],
    ["/bin/zsh -lc 'ls' ; rm -rf x", undefined],
    ['npm test', undefined],
  ])
    assert.equal(unwrapped(given!), shown ?? given);
});

test('commands of Antigravity, and output that comes bit by bit', async (t) => {
  const call = { toolCallId: '1', kind: 'execute', title: 'cat a', rawInput: { CommandLine: 'cat a; ls', toolSummary: 'Read a' } };
  assert.deepEqual(toolCall(call), { id: '1', name: 'Bash', summary: 'cat a; ls', title: 'Read a' });
  assert.match(permissionRequest(call, undefined).detail, /cat a; ls/);
  assert.equal(outputText({ toolCallId: '1', content: [{ type: 'content', content: { type: 'text', text: 'Command exited with code 0.\n\nCommand output:\nhi\r\n' } }] }), 'hi\n');
  const a = await start(t);
  const outputs: string[] = [];
  a.session.on('toolOutput', (o) => outputs.push(o.text));
  a.session.on('toolResult', (r) => outputs.push(`= ${r.text}`));
  const more = (data: string, status?: string) => ({ update: { sessionUpdate: 'tool_call_update', toolCallId: '1', status, _meta: { terminal_output_delta: { data } } } });
  await a.say([{ update: { sessionUpdate: 'tool_call', status: 'in_progress', ...call, content: [{ type: 'terminal' }] } }, more('one\n'), more('two\n'), more('three\n', 'completed')]);
  assert.deepEqual(outputs, ['one\n', 'one\ntwo\n', '= one\ntwo\nthree\n']);
});

test('without "always" from the agent, the extension offers it', async (t) => {
  const a = await start(t, {}, {}, undefined, { noAlways: true });
  a.answer = 'always';
  const tool = { toolCallId: 'x', kind: 'execute', title: 'ls', rawInput: { CommandLine: 'ls' } };
  await a.say([{ tool }]);
  assert.match(a.asked[0].always!, /run ls without asking/);
  await a.say([{ tool }]);
  assert.equal(a.asked.length, 1);
  await a.say([{ tool: { ...tool, rawInput: { CommandLine: `echo ${'x'.repeat(90)}` } } }]);
  assert.equal(a.asked[1].always, undefined, 'too long to know it again');
});

test("Antigravity's subagents work in the background until the turn ends", async (t) => {
  const a = await start(t, {}, {}, undefined, { subagents: antigravitySubagents });
  const seen = watch(a);
  const id = 'a953bfcd-d9c9-4f5b-8093-2b5c09419486';
  const call = { toolCallId: 'call_1', kind: 'other', title: 'Run invoke_subagent', rawInput: { Prompt: 'Look', Role: 'Step 1: checker', TypeName: 'self' } };
  await a.say([
    { update: { sessionUpdate: 'tool_call', status: 'in_progress', ...call } },
    { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed' } },
    { update: { sessionUpdate: 'tool_call', toolCallId: `${id}:call_2`, kind: 'execute', title: 'ls', status: 'pending', rawInput: { CommandLine: 'ls' } } },
    { sleep: 400 },
    { say: 'done' },
  ]);
  assert.equal(seen.history[0][0].status, 'running');
  assert.deepEqual(
    seen.tasks.map(({ title, agentType, status, steps }) => ({ title, agentType, status, steps })),
    [{ title: 'Step 1: checker', agentType: 'checker', status: 'completed', steps: ['Bash ls'] }],
  );
  assert.deepEqual(seen.tools, ['call_1']);
  const start2 = (id: string) => ({ update: { sessionUpdate: 'tool_call', status: 'in_progress', ...call, toolCallId: id } });
  await a.say([
    start2('a'),
    start2('b'),
    { sleep: 2300 },
    { update: { sessionUpdate: 'tool_call', toolCallId: 'q', kind: 'other', title: 'Run ask_question', rawInput: { questions: [] } } },
    start2('c'),
    { sleep: 400 },
  ]);
  const asked = seen.history.filter((l) => l.length === 4 && l[3].status === 'running').at(-1)!;
  assert.deepEqual(
    asked.map((x) => x.status),
    ['completed', 'completed', 'completed', 'running'],
    'a question, or the next step, means that the earlier ones have reported',
  );
});

test('a field for own words is not a question of its own', () => {
  const antigravityForm = formQuestions({
    message: 'The agent has a question.',
    requestedSchema: {
      properties: {
        q1: {
          type: 'string',
          title: 'Red or blue?',
          oneOf: [
            { const: '1', title: 'Red' },
            { const: '2', title: 'Blue' },
          ],
        },
        q1_other: { type: 'string', title: 'Other' },
      },
    },
  });
  assert.deepEqual(
    antigravityForm.questions.map((q) => [q.question, q.options.map((o) => o.label)]),
    [['Red or blue?', ['Red', 'Blue']]],
  );
  assert.deepEqual(antigravityForm.content({ 'Red or blue?': 'Blue' }), { q1: '2' });
  assert.deepEqual(antigravityForm.content({ 'Red or blue?': 'Green' }), { q1_other: 'Green' });
  const codexForm = formQuestions({
    message: 'Which?',
    requestedSchema: { properties: { question_0: { type: 'string', title: 'Which?', oneOf: [{ const: 'Red' }, { const: 'None of the above' }] }, question_0_note: { type: 'string', title: 'Note' } } },
  });
  assert.deepEqual(
    codexForm.questions[0].options.map((o) => o.label),
    ['Red'],
  );
  assert.deepEqual(codexForm.content({ 'Which?': 'Green' }), { question_0: 'None of the above', question_0_note: 'Green' });
});

test('only what changed is in a diff', () => {
  assert.deepEqual(lineDiff('one\ntwo\n', 'one\nthree\n'), [' one', '-two', '+three']);
  assert.deepEqual(lineDiff('', 'hi\n'), ['+hi']);
  const lines = Array.from({ length: 30 }, (_, i) => `${i}`);
  const after = lines.map((l) => (l === '5' ? 'five' : l === '25' ? 'twenty-five' : l));
  assert.deepEqual(lineDiff(lines.join('\n'), after.join('\n')), [' 2', ' 3', ' 4', '-5', '+five', ' 6', ' 7', ' 8', '', ' 22', ' 23', ' 24', '-25', '+twenty-five', ' 26', ' 27', ' 28']);
  const call = {
    toolCallId: '1',
    kind: 'edit',
    content: [
      { type: 'diff' as const, path: '/p/a.txt', oldText: 'x\n', newText: 'y\n' },
      { type: 'diff' as const, path: '/p/b.txt', oldText: null, newText: 'b\n' },
    ],
  };
  assert.equal(permissionRequest(call, undefined).action, 'edit a.txt and 1 more file');
});

test('both can lead: the name and step go where they are seen, and roles come from files', () => {
  const w = {
    ...emptyWorkflow(),
    name: 'x',
    track: true,
    steps: [{ id: 'a', kind: 'agents' as const, title: 'Check', instructions: '', members: [newMember('qa', 'Test'), newMember('Explore', 'Look')] }],
  };
  for (const words of [CODEX_LEADS, ANTIGRAVITY_LEADS]) {
    const brief = leadBrief(w, words, [{ name: 'qa', file: '/p/qa.md' }]);
    assert.match(brief, /read its file first and to work as it says: qa: \/p\/qa\.md/);
    assert.doesNotMatch(brief, /Agent tool|AskUserQuestion|mcp__|general-purpose|`description`/);
  }
});

test('Codex and Antigravity: not installed, not signed in, ready', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-'));
  const key = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  t.after(() => {
    if (key) process.env.GEMINI_API_KEY = key;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const script = (name: string, body: string) => (fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 }), path.join(dir, name));
  const codexWith = (status: string) =>
    codex.account({
      ...readConfig('codex'),
      codexPath: script(
        'codex-acp',
        `[ "$1" = --version ] && echo "codex-acp 2.17.0" && exit\nread a; echo '{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{"auth":{"status":{}}}}}'\nread a; echo '{"jsonrpc":"2.0","id":2,"result":${status}}'`,
      ),
    });
  assert.deepEqual(await codexWith('{"state":"unauthenticated"}'), { state: 'signedOut', version: 'Codex adapter 2.17.0' });
  assert.deepEqual(await codexWith('{"state":"authenticated","accounts":[{"label":"ChatGPT Plus","email":"anna@example.com"}]}'), {
    state: 'ready',
    version: 'Codex adapter 2.17.0',
    who: 'anna@example.com',
  });
  const agyWith = (body: string) => antigravity.account({ ...readConfig('antigravity'), antigravityPath: script('agy', `[ "$1" = --version ] && echo 1.6.2 && exit\n${body}`) });
  assert.deepEqual(await agyWith('echo "Error: not signed in; run login" >&2; exit 1'), { state: 'signedOut', version: 'Antigravity CLI 1.6.2' });
  assert.deepEqual(await agyWith('echo "Signed in as anna@example.com (Google OAuth)."'), { state: 'ready', version: 'Antigravity CLI 1.6.2', who: 'anna@example.com' });
  for (const [agent, setting] of [
    [codex, 'codexPath'],
    [antigravity, 'antigravityPath'],
  ] as const) {
    const missing = await agent.account({ ...readConfig(agent.id as 'codex'), [setting]: path.join(dir, 'nothing') });
    assert.equal(missing.state, 'missing');
    assert.match(missing.problem!, new RegExp(`antiphon\\.${setting}`));
  }
});
