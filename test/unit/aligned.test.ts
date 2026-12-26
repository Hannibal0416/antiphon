import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import { z } from 'zod';
import { agents } from '../../src/agents';
import { Checkpoints, dropOldCheckpoints } from '../../src/agents/acp/checkpoints';
import { running, startedBy, stopTree } from '../../src/agents/acp/processes';
import type { ToolInfo } from '../../src/agents/acp/protocol';
import { Shells, type ShellRules } from '../../src/agents/acp/shells';
import type { ToolServer } from '../../src/agents/acp/toolServer';
import { childOf } from '../../src/agents/antigravity/subagents';
import { ourTools, TextCalls, toolsNote } from '../../src/agents/common/ourTools';
import type { AgentTool } from '../../src/agents/common/tools';
import { copilotMoved, CopilotTasks } from '../../src/agents/copilot/tasks';
import { grokShells } from '../../src/agents/grok/shells';
import { readConfig } from '../../src/config';
import { startsWithTools } from '../helpers/aligned';
import { start } from '../helpers/acp';
import type { ToolCall, ToolOutput } from '../../src/types';

const OTHERS = ['copilot', 'codex', 'antigravity', 'grok'] as const;
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function until(done: () => unknown, ms = 8000): Promise<void> {
  for (const end = Date.now() + ms; !done(); await tick()) if (Date.now() > end) throw new Error('took too long');
}
function folder(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aligned-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('every agent offers the same as Claude, but for what only makes sense with Claude Code', () => {
  for (const id of OTHERS) assert.deepEqual(agents[id].can, { ...agents.claude.can, claudePanel: false, compactAt: false }, id);
});

// ---- rewind

test('rewind: files go back to how they were before a message, with their exact bytes', async (t) => {
  const { cwd, session, edit } = await start(t);
  const [a, b] = ['a.txt', 'b.txt'].map((f) => path.join(cwd, f));
  const bytes = Buffer.from([0xff, 0x0d, 0x0a, 0x41]);
  fs.writeFileSync(a, bytes);
  const say = (id: string, ...steps: object[]) =>
    new Promise<void>((resolve) => {
      session.once('turnEnd', () => resolve());
      session.send(JSON.stringify(steps), undefined, undefined, id);
    });
  await say('1', edit(a, 'one\n'));
  await say('2', edit(a, 'two\n'), edit(b, 'new\n'), edit(a, 'three\n'));
  await say('3', { say: 'nothing' });
  assert.deepEqual((await session.rewindFiles('3', false)).filesChanged, []);
  assert.deepEqual((await session.rewindFiles('2', true)).filesChanged, [a, b]);
  assert.equal(fs.readFileSync(a, 'utf8'), 'three\n', 'a preview changes nothing');
  await session.rewindFiles('2', false);
  assert.deepEqual([fs.readFileSync(a, 'utf8'), fs.existsSync(b)], ['one\n', false]);
  await session.rewindFiles('1', false);
  assert.deepEqual(fs.readFileSync(a), bytes);
  assert.deepEqual(await session.rewindFiles('unknown', true), { canRewind: false });
  // It is still known when the conversation is opened again.
  await say('4', edit(a, 'four\n'));
  new Checkpoints(session.sessionId!).rewind('4', false);
  assert.deepEqual(fs.readFileSync(a), bytes);
});

test('rewind: a link is not written through, and what is older than a month is dropped', (t) => {
  const dir = folder(t);
  const [file, elsewhere] = ['a.txt', 'secret.txt'].map((f) => path.join(dir, f));
  fs.writeFileSync(file, 'was');
  fs.writeFileSync(elsewhere, 'other');
  const c = new Checkpoints(dir);
  c.sent('1', 'hi');
  assert.equal(c.keep(file), true);
  assert.equal(c.keep(file), false, 'only the first edit counts');
  fs.rmSync(file);
  fs.symlinkSync(elsewhere, file);
  assert.deepEqual(c.rewind('1', false), { canRewind: true, filesChanged: [], skippedLinks: 1 });
  assert.equal(fs.readFileSync(elsewhere, 'utf8'), 'other');
  dropOldCheckpoints();
  assert.equal(new Checkpoints(dir).rewind('1', true).canRewind, true);
  dropOldCheckpoints(Date.now() + 31 * 24 * 60 * 60 * 1000);
  assert.equal(new Checkpoints(dir).rewind('1', true).canRewind, false);
});

// ---- commands in the background

function shells(rules?: ShellRules) {
  const seen: ToolOutput[] = [];
  const told: string[] = [];
  const s = new Shells({ rules: () => rules, pid: () => process.pid, report: (o) => seen.push(o), changed: () => {}, tell: (text) => told.push(text), waits: () => false });
  const call = (id: string, command: string): ToolInfo => ({ toolCallId: id, kind: 'execute', rawInput: { command } });
  return { s, seen, told, call };
}

/** As an agent does it. */
async function runs(t: TestContext, command: string) {
  const { spawn } = await import('node:child_process');
  const child = spawn('/bin/sh', ['-c', command], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  await tick(100);
  return child;
}

test('background: an agent without a way of its own is told not to wait, and the process is stopped', async (t) => {
  const { s, seen, told, call } = shells();
  t.after(() => s.closed());
  const command = 'sleep 31; echo "a  b"';
  const child = await runs(t, command);
  s.started(call('1', command));
  await until(() => seen.length);
  assert.deepEqual([seen[0].background, seen[0].text], [false, ''], 'it can be moved before it prints anything');
  await s.background('1');
  assert.match(told[0], /sleep 31[^]*Do not wait/);
  assert.deepEqual([seen.at(-1)!.background, s.tasks()[0].status, s.tasks()[0].kind], [true, 'running', 'shell']);
  await s.stop('1');
  await until(() => child.signalCode);
  await until(() => seen.at(-1)!.done, 9000);
  assert.deepEqual([seen.at(-1)!.done, s.tasks()[0].status], ['stopped', 'stopped']);
  await assert.rejects(s.stop('1'), /already finished/);
});

test('background: a command that outlives its turn is kept, and its end is reported once', async (t) => {
  const { s, seen, call } = shells();
  t.after(() => s.closed());
  await runs(t, 'sleep 32');
  s.started(call('1', 'sleep 32'));
  s.started(call('2', 'sleep 33'));
  await s.turnEnded();
  assert.deepEqual(
    seen.map((o) => [o.id, o.background]),
    [['1', true]],
    'the other one has no process any more',
  );
  assert.equal(s.ended({ ...call('1', 'sleep 32'), status: 'failed', printed: 'oh' }), true);
  assert.deepEqual([seen.at(-1)!.done, seen.at(-1)!.text], ['failed', 'oh']);
  const count = seen.length;
  s.ended({ ...call('1', 'sleep 32'), status: 'failed' });
  assert.equal(seen.length, count);
});

test('background: a call that ends in the foreground is an ordinary result', (t) => {
  const { s, call } = shells();
  t.after(() => s.closed());
  s.started(call('1', 'ls'));
  assert.equal(s.ended({ ...call('1', 'ls'), status: 'completed' }), false);
  assert.equal(s.has('1'), false);
});

test('background: the right one of two equal commands is found, and only what the agent started', async (t) => {
  const command = "sleep 34; echo 'é\n2'";
  const [first, second] = [await runs(t, command), await runs(t, command)];
  const all = await startedBy(process.pid);
  assert.deepEqual(
    running(all, command).map((p) => p.pid),
    [first.pid, second.pid],
  );
  assert.deepEqual(running(all, 'sleep 34567'), []);
  assert.deepEqual(running(all, ''), []);
  stopTree(all, running(all, command)[1]);
  await until(() => second.signalCode);
  assert.equal(first.signalCode, null);
});

test('Grok: its own requests move and stop a command, and say how it went', async () => {
  const asked: unknown[] = [];
  let task: object = { task_id: 'c1', output: 'one\n', completed: false };
  const rules = grokShells(async (method: string, params: unknown) => (asked.push([method, params]), { result: { tasks: [task] } }) as never, 's');
  assert.deepEqual(rules.moved({ toolCallId: 'c1', rawOutput: { type: 'BackgroundTaskStarted', task_id: 'c1' } }), { id: 'c1' });
  assert.equal(rules.moved({ toolCallId: 'c1', rawOutput: { type: 'Bash' } }), undefined);
  const shell = { callId: 'c1', command: 'x', id: 'c1' };
  await rules.background!(shell);
  await rules.stop!(shell);
  assert.deepEqual(asked, [
    ['_x.ai/terminal/background', { sessionId: 's', terminalId: 'c1' }],
    ['_x.ai/task/kill', { sessionId: 's', taskId: 'c1' }],
  ]);
  assert.deepEqual(await rules.look!(shell), { text: 'one\n', state: 'running' });
  for (const [more, state] of [
    [{ exit_code: 0 }, 'completed'],
    [{ exit_code: 2 }, 'failed'],
    [{ signal: 'killed' }, 'failed'],
    [{ signal: 'killed', explicitly_killed: true }, 'stopped'],
  ] as const) {
    task = { ...task, completed: true, ...more };
    assert.equal((await rules.look!(shell))!.state, state);
    task = { task_id: 'c1', output: 'one\n' };
  }
});

// ---- Copilot's extension

/** Plays the part of helpers/copilot. */
function extension(tasks: CopilotTasks, list: object[]) {
  const asked: [string, object][] = [];
  const socket = net.connect(tasks.env.ANTIPHON_COPILOT!);
  socket.write('{"ready":true}\n');
  createInterface({ input: socket }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method !== 'list') asked.push([method, params]);
    const result = { list: { tasks: list }, promoteToBackground: { promoted: true }, getProgress: { progress: { recentOutput: 'one' } }, cancel: { cancelled: true } }[method as string];
    socket.write(`${JSON.stringify({ id, result })}\n`);
  });
  return asked;
}

test('Copilot: its extension moves and stops a command, and stops one subagent', async (t) => {
  const tasks = new CopilotTasks(folder(t), folder(t));
  t.after(() => tasks.close());
  await tasks.open();
  const asked = extension(tasks, [
    { type: 'shell', id: '0', status: 'running', command: 'ls', canPromoteToBackground: true },
    { type: 'agent', id: 'a7', status: 'running', toolCallId: 'call_1' },
  ]);
  assert.deepEqual(await tasks.missing(), {});
  const shell = { callId: 'c', command: 'ls' };
  await tasks.shells!.background!(shell);
  await tasks.shells!.stop!({ ...shell, id: '0' });
  assert.deepEqual(await tasks.shells!.look!({ ...shell, id: '0' }), { text: 'one', state: 'running' });
  await tasks.stopSubagent('call_1');
  assert.deepEqual(asked, [
    ['promoteToBackground', { id: '0' }],
    ['cancel', { id: '0' }],
    ['getProgress', { id: '0' }],
    ['cancel', { id: 'a7' }],
  ]);
  await assert.rejects(tasks.stopSubagent('call_2'), /already finished/);
  const moved = (content: string) => copilotMoved({ toolCallId: 'c', rawOutput: { content } });
  assert.deepEqual(moved('<command with shellId: 0 moved to background by the user>'), { id: '0' });
  assert.deepEqual(moved('<command started in background with shellId: 1>'), { id: '1' });
  assert.equal(moved('ok\n<shellId: 0 completed with exit code 0>'), undefined);
});

test('Copilot: no other extension starts because of ours, and without ours the buttons are hidden', async (t) => {
  const [cwd, home] = [folder(t), folder(t)];
  const launch = (extensionName: string) => ({ toolCall: { toolCallId: 'extension-launch-1', rawInput: { extensionName } }, options: [] });
  const tasks = new CopilotTasks(cwd, home);
  t.after(() => tasks.close());
  assert.deepEqual([tasks.answers(launch('plugin:antiphon:antiphon')), tasks.answers(launch('user:mine')), tasks.answers({ toolCall: { toolCallId: 'c' }, options: [] })], [true, false, undefined]);
  // Its owner has them on, so they are asked as always.
  fs.writeFileSync(path.join(home, 'settings.json'), '{"experimental": true}');
  const on = new CopilotTasks(cwd, home);
  t.after(() => on.close());
  assert.deepEqual([on.answers(launch('plugin:antiphon:antiphon')), on.answers(launch('user:mine'))], [true, undefined]);
  fs.rmSync(path.join(home, 'settings.json'));
  // Copilot would start those of a trusted project without asking.
  execFileSync('git', ['init', '-q'], { cwd });
  fs.mkdirSync(path.join(cwd, '.github', 'extensions', 'theirs'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'inside'));
  const none = new CopilotTasks(path.join(cwd, 'inside'), home);
  assert.deepEqual([none.args, none.env, await none.missing()], [[], {}, { background: false, stopTasks: false }]);
});

// ---- one subagent

test('Antigravity: the session of a subagent is found by its name and order, and never guessed', (t) => {
  const home = folder(t);
  const dir = path.join(home, 'antigravity-cli', 'brain', 's', '.system_generated', 'subagents');
  assert.equal(childOf(home, 's', { title: 'helper', later: 0 }), undefined);
  fs.mkdirSync(dir, { recursive: true });
  const add = (id: string, role: string, spawnStepIndex: number) =>
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ conversationId: id, subagentDescriptor: { role }, spawnStepIndex }));
  add('z', 'helper', 2);
  add('a', 'helper', 10);
  add('m', 'other', 4);
  assert.deepEqual([childOf(home, 's', { title: 'helper', later: 0 }), childOf(home, 's', { title: 'helper', later: 1 }), childOf(home, 's', { title: 'other', later: 0 })], ['a', 'z', 'm']);
  assert.equal(childOf(home, 's', { title: 'helper', later: 2 }), undefined);
  add('b', 'helper', 10);
  assert.equal(childOf(home, 's', { title: 'helper', later: 0 }), undefined, 'two of one name in the same step');
});

// ---- the tools

const idea = { name: 'look', description: 'Look', steps: [{ title: 'Look', agents: [{ agent: 'x', task: 'y' }] }] };

/** A call of one of our tools as each program reports it, with the question that comes before it. */
const CALLS: Record<(typeof OTHERS)[number], (server: string, tool: string, input: object) => { call: ToolInfo; asked: ToolInfo }> = {
  copilot: (server, tool, input) => ({
    // It takes the title from the description, if there is one.
    call: { toolCallId: '1', kind: 'other', title: 'description' in input ? String(input.description) : `${server}-${tool}`, rawInput: { ...input } },
    asked: { toolCallId: '1', kind: 'other', title: tool, rawInput: { ...input } },
  }),
  codex: (server, tool, input) => ({
    call: { toolCallId: '1', kind: 'execute', title: `${server}: ${tool}`, rawInput: { server, tool, arguments: input }, _meta: { is_mcp_tool_call: true } },
    asked: { toolCallId: '1', kind: 'execute' },
  }),
  antigravity: (ServerName, ToolName, Arguments) => {
    const call = { toolCallId: '1', name: 'call_mcp_tool', kind: 'execute', title: `MCP Tool ${ToolName}`, rawInput: { ServerName, ToolName, Arguments } };
    return { call, asked: call };
  },
  grok: (server, tool, tool_input) => {
    const call = { toolCallId: '1', kind: 'other', title: `${server}__${tool}`, rawInput: { variant: 'UseTool', tool_name: `${server}__${tool}`, tool_input } };
    return { call, asked: call };
  },
};

for (const id of OTHERS) {
  test(`${id}: our tools are used without a question, and saving a workflow asks in plain words`, async (t) => {
    const mcpTool = (agents[id].session({ cwd: '/tmp', permissionMode: 'ask', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined, helper: true }, readConfig()) as any)
      .profile.mcpTool;
    const s = await startsWithTools(t, { id, mcpTool });
    const { name } = (s.session as any).tools as ToolServer;
    const calls: ToolCall[] = [];
    s.session.on('tool', (c) => calls.push(c));
    const use = async (server: string, tool: string, input: object) => {
      const { call, asked } = CALLS[id](server, tool, input);
      const count = s.asked.length;
      await s.say([
        { update: { sessionUpdate: 'tool_call', status: 'pending', ...call } },
        { ownAsk: ['session/request_permission', { toolCall: asked, options: [{ optionId: 'yes', kind: 'allow_once' }] }] },
      ]);
      return s.asked.slice(count).map((r) => `${r.action}: ${r.detail}`);
    };
    assert.deepEqual(await use(name, 'workflows_list', {}), []);
    assert.equal(calls.at(-1)!.name, 'mcp__workflows__list');
    assert.deepEqual(await use(name, 'board_start_card', { title: 'Dogs', plan: 'Look' }), []);
    assert.equal(calls.at(-1)!.summary, 'Dogs');
    assert.match((await use(name, 'workflows_save', idea))[0], /^save the workflow look: \/look: Look\n1\. Look \(x: y\)/);
    // The same call to somebody else's server, and what doesn't fit the tool.
    assert.equal((await use('antiphon-000000000000', 'workflows_list', {})).length, 1);
    assert.equal((await use(name, 'workflows_list', { command: 'rm -rf /' })).length, 1);
    await s.session.setPermissionMode('readOnly');
    assert.deepEqual(await use(name, 'workflows_list', {}), []);
    assert.match(s.text, /"optionId":"yes"/);
    await use(name, 'workflows_save', idea);
    assert.match(s.text, /cancelled/, 'nothing is saved in read-only mode');
  });
}

const tool = (name: string, run: (input: never) => Promise<string>, input: z.ZodObject = z.object({})): AgentTool => ({ name, description: `About ${name}`, input, run }) as AgentTool;

test('tools by text: calls run in order, and only the answers that matter come back', async () => {
  const done: string[] = [];
  let allow = false;
  const tools = [
    tool('workflows_list', async () => (await tick(30), done.push('list'), 'None yet')),
    tool('workflows_save', async () => (done.push('save'), 'Saved')),
    tool('board_start_card', async () => (done.push('card'), 'On the board'), z.object({ title: z.string() })),
  ];
  const calls = new TextCalls({ tools: () => tools, shown: () => () => {}, allowed: async () => allow, changed: () => {} });
  calls.call({ tool: 'workflows_list' });
  calls.call({ tool: 'board_start_card', input: { title: 'x' } });
  assert.deepEqual([calls.unread, calls.busy], [true, true]);
  assert.equal(await calls.answers(), 'workflows_list answers:\n\nNone yet', 'the card says nothing');
  assert.deepEqual([done, calls.busy], [['list', 'card'], false]);
  calls.call({ tool: 'board_start_card', input: {} });
  calls.call({ tool: 'delete' });
  calls.call({ tool: 'workflows_save' });
  const answers = (await calls.answers())!;
  assert.match(answers, /board_start_card did not work: the input is not right\.[^]*title[^]*delete did not work: there is no such tool[^]*workflows_save answers:\n\nThe user said no/);
  allow = true;
  calls.call({ tool: 'workflows_save' });
  assert.match((await calls.answers())!, /Saved/);
  calls.call({ tool: 'workflows_list' });
  const stopped = calls.answers();
  calls.stopAll();
  assert.equal(await stopped, undefined);
});

test('tools: what an agent is told names the server, or how to write a call without one', () => {
  const tools = ourTools({ workflows: {} as never, board: {} as never }, 'copilot');
  assert.deepEqual(
    tools.map((x) => x.name),
    ['workflows_list', 'workflows_how_to_create', 'workflows_save', 'workflows_use', 'board_start_card', 'board_finish_card', 'board_task_card'],
  );
  const other = { ref: 'tester', description: 'Tests\nall', by: { agent: 'codex' as const, model: 'm', effort: '' } };
  const byServer = toolsNote(tools, 'the `ask_user` tool', 'antiphon-1', [other]);
  assert.match(byServer, /MCP server `antiphon-1`: `workflows_list`/);
  assert.doesNotMatch(byServer, /writing this block into your reply, as normal text/);
  assert.match(byServer, /tester, with Codex: Tests all\n {2}`\{"with":"codex","agent":"tester","model":"m"/);
  const byText = toolsNote(tools, 'the `ask_user` tool', undefined, []);
  assert.match(byText, /\{"tool": "<name>", "input": \{\}\}/);
  assert.match(byText, /`workflows_save`: [^]*Input: \{"type":"object"/);
  assert.ok(byText.length < 9000, `${byText.length} letters are sent with the first message`);
  assert.equal(toolsNote([], '', undefined, []), '');
});
