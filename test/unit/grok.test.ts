import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, type TestContext } from 'node:test';
import type { Profile } from '@antiphon/core/agents/acp/acpSession';
import { acpConversations } from '@antiphon/core/agents/acp/saved';
import { filesOf, outputText, permissionRequest } from '@antiphon/core/agents/acp/toolInfo';
import type { SessionOptions } from '@antiphon/core/agents/common/agent';
import { grokAnswer, grokAsked, grokNews } from '@antiphon/core/agents/grok/extensions';
import { grok } from '@antiphon/core/agents/grok/grok';
import { grokSubagents } from '@antiphon/core/agents/grok/subagents';
import { readConfig } from '@antiphon/core/config';
import { leadBrief } from '@antiphon/shared/workflows/brief';
import { emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { start, watch } from '../helpers/acp';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const asking = { id: 'default', opening: { autoMode: false }, asksFirst: true };

/** As Grok Build 1.0.116 does it, tried with the real program and a stand-in for the model. */
const GROK: Partial<Profile> = {
  modes: undefined,
  ownModes: { ask: asking, acceptEdits: asking, readOnly: asking, plan: { ...asking, id: 'plan' }, auto: { id: 'default', opening: { autoMode: true } } },
  noise: /^$/,
  subagents: grokSubagents,
  unlabelled: true,
  detailsLater: (x) => !x.kind,
  startsItself: true,
  news: grokNews,
  answer: grokAnswer,
  hidden: ['always-approve'],
  noAlways: true,
  asked: grokAsked,
  keeps: (file) => file.endsWith('/home/sessions/s1/plan.md'),
  steer: (sessionId, text) => ({ method: 'own/steer', params: { sessionId, text } }),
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
  const a = await begin(t, { permissionMode: 'auto' });
  const file = path.join(a.cwd, 'a.txt');
  const fresh = path.join(a.cwd, 'new.txt');
  fs.writeFileSync(file, 'one\nthree\n');
  fs.writeFileSync(fresh, 'x');
  const edit = (id: string, at: string, oldText: string, newText: string, ...details: object[]) => [
    call(id),
    more(id, { kind: 'edit', title: 'Edit', content: [{ type: 'diff', path: at, oldText, newText, _meta: details.length ? { details } : undefined }] }),
    more(id, { status: 'completed' }),
  ];
  await a.say([...edit('t1', file, 'two', 'three'), ...edit('t2', fresh, '', 'x')]);
  assert.deepEqual(a.edited, [
    [file, 'one\ntwo\n'],
    [fresh, null],
  ]);

  // The text is there twice, or nowhere: the agent says in which line it was.
  const twice = path.join(a.cwd, 'twice.txt');
  fs.writeFileSync(twice, 'one\na one\nb\n');
  a.edited.length = 0;
  await a.say([
    ...edit('t3', twice, 'one x', 'one', { old_string: 'one x', new_string: 'one', new_line: 2, line_prefix: 'a ' }),
    ...edit('t4', twice, 'c\n', '', { old_string: 'c\n', new_string: '', new_line: 3, line_prefix: '' }),
    ...edit('t5', twice, '1', 'one', { old_string: '1', new_string: 'one', new_line: 1 }, { old_string: '1', new_string: 'one', new_line: 2, line_prefix: 'a ' }),
    ...edit('t6', twice, 'x', 'one'),
  ]);
  assert.deepEqual(
    a.edited,
    ['one\na one x\nb\n', 'one\na one\nc\nb\n', '1\na 1\nb\n'].map((was) => [twice, was]),
    'and what is not sure is left out',
  );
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
});

test('changes of the mode are made one after the other', async (t) => {
  const a = await begin(t);
  await a.say([{ log: true }]);
  await Promise.all([a.session.setPermissionMode('auto'), a.session.setPermissionMode('ask'), a.session.setPermissionMode('auto'), a.session.setPermissionMode('readOnly')]);
  await a.say([{ log: true }]);
  const done = [...a.text.matchAll(/"close"|"autoMode":\w+/g)].map((m) => m[0]);
  assert.deepEqual(done, ['"close"', '"autoMode":true', '"close"', '"autoMode":false', '"close"', '"autoMode":true', '"close"', '"autoMode":false']);
  await a.say([{ quiet: true, ...a.run('touch x') }]);
  assert.equal(a.asked.length, 0, 'read-only refuses it');
});

test('auto mode can be turned off while it works: it asks, stops the work and keeps what was said since', async (t) => {
  const a = await begin(t, { permissionMode: 'auto' });
  const busy = a.say([{ sleep: 3000 }, says('Too late')]);
  await pause(50);
  a.answer = 'no';
  await assert.rejects(a.session.setPermissionMode('ask'), /the mode stays as it was/);
  assert.equal(a.session.busy, true);
  assert.match(a.asked[0].action, /^stop what it is doing now, because its auto mode/);

  a.answer = 'yes';
  a.session.send(JSON.stringify([says('Next.'), { log: true }]));
  const change = a.session.setPermissionMode('ask');
  await busy;
  await change;
  while (a.ends < 2) await pause(10);
  assert.doesNotMatch(a.text, /Too late/);
  assert.match(a.text, /Next\.[\s\S]*"close"[\s\S]*"autoMode":false/, 'said in the new mode');
});

test('commands in the background are not stopped by a change of the mode without a question', async (t) => {
  const a = await begin(t);
  const task = (command: string, status: string) => ({ command, status });
  await a.say([news({ sessionUpdate: 'background_tasks', tasks: [task('npm run watch', 'running'), task('ls', 'completed')] })]);
  await a.session.setPermissionMode('plan');
  assert.equal(a.asked.length, 0, 'this change stops nothing');
  a.answer = 'no';
  await assert.rejects(a.session.setPermissionMode('auto'), /the mode stays as it was/);
  assert.deepEqual([a.asked[0].action.split(',')[0], a.asked[0].detail], ['stop a command in the background', 'npm run watch']);
  a.answer = 'yes';
  await a.session.setPermissionMode('auto');
  await a.session.setPermissionMode('ask');
  assert.equal(a.asked.length, 2, 'it is gone now');
});

test('a typed command that is hidden from the menu is refused', async (t) => {
  const a = await begin(t);
  const errors: (string | undefined)[] = [];
  a.session.on('turnEnd', ({ error }) => errors.push(error));
  await a.say('/always-approve');
  await a.say(' /Always-Approve now');
  assert.match(errors[0]!, /^\/always-approve can't be used here/);
  assert.match(errors[1]!, /^\/always-approve can't be used here/);
  assert.equal(a.text, '', 'it never got there');
  const busy = a.say([{ sleep: 100 }]);
  assert.throws(() => a.session.steer('/always-approve', () => {}), /can't be used here/);
  await busy;
  await a.say('/compact');
  assert.match(a.text, /\/compact/);
});

test('a question of a subagent stays after the turn, until it is answered, or the subagent or the agent is stopped', async (t) => {
  const open: { action: string; signal: AbortSignal; answer: () => void }[] = [];
  const a = await begin(t, { askPermission: ({ action }, signal) => new Promise((resolve) => open.push({ action, signal, answer: () => resolve({ answer: 'yes' }) })) });
  const asks = (id: string, child: string, later?: number) => ({ later, of: child, quiet: true, tool: { ...a.run(id).tool, _meta: { 'x.ai/requestingSessionId': child } } });
  const spawned = (id: string) => news({ sessionUpdate: 'subagent_spawned', child_session_id: id, description: id });
  await a.say([spawned('c1'), spawned('c2'), asks('early', 'c1', 1), { sleep: 60 }, asks('late', 'c1', 60), asks('other', 'c2', 60)]);
  await pause(150);
  assert.equal(open.length, 3, 'the one from after the turn is asked too');
  assert.deepEqual(
    open.map((o) => o.signal.aborted),
    [false, false, false],
  );
  await a.session.stopTask('c2');
  assert.deepEqual(
    open.map((o) => o.signal.aborted),
    [false, false, true],
  );
  open[0].answer();
  await pause(10);
  await a.session.interrupt();
  assert.deepEqual(
    open.map((o) => o.signal.aborted),
    [false, true, true],
  );
});

test('a change without a question stops the agent, except in auto mode', async (t) => {
  const a = await begin(t);
  const errors: string[] = [];
  a.session.on('error', (e) => errors.push(e.message));
  const file = path.join(a.cwd, 'a.txt');
  await a.say([a.edit(file), { unasked: true, tool: { ...a.edit(file, 'newer\n').tool, toolCallId: 'x' } }, { sleep: 500 }, says('And on')]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /changed a\.txt without asking, so Antiphon stopped it/);
  assert.doesNotMatch(a.text, /And on/);
  await a.session.setPermissionMode('auto');
  await a.say([{ unasked: true, tool: { ...a.edit(file).tool, toolCallId: 'y' } }, says('And on')]);
  assert.equal(errors.length, 1);
  assert.match(a.text, /And on/);
});

test('edits are accepted, but not of files that let something run later', async (t) => {
  const a = await begin(t, { permissionMode: 'acceptEdits' });
  const at = (f: string) => path.join(a.cwd, f);
  fs.mkdirSync(at('.git'));
  fs.symlinkSync(at('.git'), at('harmless'));
  const edit = (f: string) => ({ tool: { ...a.edit(at(f)).tool, write: undefined } });
  await a.say(['src/a.ts', '.github/workflows/ci.yml', '.claude/agents/x.md', 'my.git/x'].map(edit));
  assert.equal(a.asked.length, 0);
  await a.say(['.git/hooks/pre-commit', '.GIT/config', '.claude/settings.local.json', '.vscode/tasks.json', 'sub/.husky/x', 'harmless/hooks/x', '.mcp.json'].map(edit));
  assert.equal(a.asked.length, 7);
  await a.say([edit('home/sessions/s1/plan.md')]);
  assert.equal(a.asked.length, 7, 'its own plan');
});

test('what a hook adds to a question is not shown, but what it would do is', async (t) => {
  const a = await begin(t);
  const hook = " — hook 'plugin/antiphon-asks/hooks:pre_tool_use[0].hooks[0]' asks: Antiphon";
  const later = { variant: 'SchedulerCreate', interval: '1h', prompt: 'Delete old logs', durable: null, fire_immediately: false };
  const script = { variant: 'Workflow', source: { type: 'script', script: 'one\ntwo' }, args: null };
  await a.say([
    { tool: { toolCallId: '1', kind: 'other', title: `Create scheduled task (every 1h)${hook}`, rawInput: later } },
    { tool: { toolCallId: '2', kind: 'other', title: `Creating workflow 'x'${hook}`, rawInput: script } },
    { tool: { toolCallId: '3', kind: 'edit', title: `Write \`b.txt\`${hook}`, rawInput: { variant: 'Write', file_path: 'b.txt', content: 'hello' } } },
  ]);
  assert.deepEqual(
    a.asked.map((r) => r.detail),
    ['Create scheduled task (every 1h)\ninterval: 1h\nprompt: Delete old logs', "Creating workflow 'x'\ntype: script\nscript: one\ntwo", 'b.txt\n+hello'],
  );
  assert.equal(a.asked[2].action, 'edit b.txt');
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

test('a turn that it started by itself says why it failed, also when the program ends', async (t) => {
  const a = await begin(t);
  const ends: unknown[] = [];
  let starts = 0;
  a.session.on('turnStart', () => starts++);
  a.session.on('turnEnd', (e) => ends.push(e));
  const error = { code: -32603, message: 'Internal error', data: { message: 'API error (status 429): slow down\n\n  Model: x' } };
  // It fails before it says a word. That of a turn of ours is told with the answer.
  await a.say([news({ sessionUpdate: 'turn_completed', error }), news({ sessionUpdate: 'turn_completed', error }, 30)]);
  await pause(80);
  assert.deepEqual(
    [starts, ends],
    [
      1,
      [
        { error: undefined, failure: undefined },
        { error: 'API error (status 429): slow down', failure: { kind: 'limit' } },
      ],
    ],
  );
  await a.say([{ ...says('It is'), later: 30 }, { exit: 60 }]);
  await pause(200);
  assert.deepEqual([starts, ends.length, a.session.busy], [2, 4, false]);
  assert.deepEqual(ends[3], { error: 'Fake session ended', failure: { kind: 'other' } });
});

test('a sign-in that is not accepted is told as one', async (t) => {
  const a = await begin(t);
  const ends: unknown[] = [];
  a.session.on('turnEnd', (e) => ends.push(e));
  await a.say([{ fail: { code: -32603, message: 'Internal error', data: { message: 'Unauthorized (401) from https://example.org', http_status: 401 } } }]);
  assert.deepEqual(ends, [{ error: 'Unauthorized (401) from https://example.org', failure: { kind: 'signIn' } }]);
});

test('two messages in one turn are not joined, as when the user said something just before its end', async (t) => {
  const a = await begin(t);
  const over = news({ sessionUpdate: 'response_completed' });
  await a.say([says('All '), says('done.'), over, says('That '), says('too.'), over]);
  assert.equal(a.text, '\n\nAll done.\n\nThat too.');
});

test('the hook asks before everything that does not only look', async () => {
  const hook = path.resolve('helpers/grok/ask.mjs');
  const asks = (tool_name: string, tool_input: object, more: object = {}) =>
    execFileSync(process.execPath, [hook], { input: JSON.stringify({ tool_name, tool_input, ...more }), encoding: 'utf8' }).includes('"permissionDecision":"ask"');
  assert.equal(asks('write', { file_path: 'a' }), true);
  assert.equal(asks('run_terminal_command', { command: 'touch a' }), true);
  assert.equal(asks('run_terminal_command', { command: 'ls' }), false);
  assert.equal(asks('run_terminal_command', { command: 'ls' }, { toolInputTruncated: true }), true);
  // Tools that are not named here are asked about, also those that a later version brings.
  const { matcher, hooks } = JSON.parse(fs.readFileSync('helpers/grok/hooks/hooks.json', 'utf8')).hooks.PreToolUse[0];
  const matched = ['read_file', 'grep', 'spawn_subagent', 'run_terminal_command', 'write', 'search_replace', 'read_file2', 'monitor'].filter((n) => new RegExp(matcher).test(n));
  assert.deepEqual(matched, ['run_terminal_command', 'write', 'search_replace', 'read_file2', 'monitor']);
  assert.equal(hooks[0].failClosed, true, 'nothing goes on when the hook fails');

  const { onlyLooks } = await import(pathToFileURL(path.resolve('helpers/grok/onlyLooks.mjs')).href);
  const looks = [
    'ls -la src | head -5',
    'git status && git diff --stat',
    'grep -rn "foo|bar" src 2>/dev/null',
    'rg "a\\b" .',
    'find . -name "*.ts"',
    'sort a | uniq -c',
    'git branch -a',
    'ps aux',
    'ps -ef',
    'cat "a\\"; rm b; "',
  ];
  const more = [
    ...['touch a', 'mkdir b', 'ls > a', 'ls $(rm a)', 'ls `rm a`', 'ls & rm a', 'ls\nrm a', 'ls | tee a', 'ls || rm a', 'A=b ls', 'cat <(rm a)', 'r"m" a', 'ls &&', ''],
    ...['find . -delete', 'find . "-de"lete', 'find *', 'rg --pre x y', 'rg "--pre=x" y', 'sort -uo a b', 'uniq a b', 'uniq a*'],
    ...['ps eww', 'ps -E', 'ps auxe', 'cat /proc/1/environ', 'cat /p*/1/environ', 'grep -a KEY "/proc/self/environ"'],
    ...['git diff --output=x', 'git branch new', 'git -c a=b status', 'git remote add a b'],
  ];
  assert.deepEqual([looks.filter((c) => !onlyLooks(c)), more.filter(onlyLooks), onlyLooks(undefined)], [[], [], false]);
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
  // Any key is taken for a sign-in.
  process.env.XAI_API_KEY = 'made up';
  t.after(() => delete process.env.XAI_API_KEY);
  assert.match((await grok.account(config)).who!, /XAI_API_KEY\. Press Test/);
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
