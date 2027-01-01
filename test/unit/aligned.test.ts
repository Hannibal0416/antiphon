import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import { z } from 'zod';
import { agents } from '@antiphon/core/agents/index';
import { Checkpoints, dropOldCheckpoints, sentIds } from '@antiphon/core/agents/acp/checkpoints';
import type { ToolInfo } from '@antiphon/core/agents/acp/protocol';
import type { ToolServer } from '@antiphon/core/agents/acp/toolServer';
import { undone } from '@antiphon/core/agents/acp/undone';
import { childOf } from '@antiphon/core/agents/antigravity/subagents';
import { ourTools, TextCalls, toolsNote } from '@antiphon/core/agents/common/ourTools';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { AgentTool } from '@antiphon/core/agents/common/tools';
import { copilotMoved, CopilotTasks } from '@antiphon/core/agents/copilot/tasks';
import { grokShells } from '@antiphon/core/agents/grok/shells';
import { readConfig } from '@antiphon/core/config';
import { startsWithTools } from '../helpers/aligned';
import { start } from '../helpers/acp';
import type { ToolCall } from '@antiphon/shared/types';

const OTHERS = ['copilot', 'codex', 'antigravity', 'grok', 'opencode', 'pi'] as const;
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
function folder(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aligned-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('every agent offers the same as Claude, but for what only makes sense with Claude Code', () => {
  // Nothing outside can move a command of OpenCode to the background.
  const lacks = (id: AgentId) => (id === 'opencode' ? { background: false } : {});
  for (const id of OTHERS) assert.deepEqual(agents[id].can, { ...agents.claude.can, claudePanel: false, compactAt: false, ...lacks(id) }, id);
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

test('rewind: what a file was before an edit that is already in it, byte for byte, or nothing if that is not sure', () => {
  const [file, madeNew] = ['/p/a', () => false];
  const latin = (s: string) => Buffer.from(s, 'latin1');
  const back = (now: Buffer | null, places: [string | null | undefined, string, number?][], made?: () => boolean) =>
    undone(
      now,
      {
        toolCallId: '1',
        content: places.map(([oldText, newText, new_line]) => ({
          type: 'diff',
          path: 'a',
          oldText,
          newText,
          ...(new_line && { _meta: { details: [{ old_string: oldText, new_string: newText, new_line }] } }),
        })),
      },
      file,
      '/p',
      made,
    );
  for (const [name, now, places, was, made] of [
    ['in the middle', latin('a\ntwo\nc\n'), [['b', 'two']], latin('a\nb\nc\n')],
    ['other letters than UTF-8', latin('caf\xe9\ntwo\n'), [['one', 'two']], latin('caf\xe9\none\n')],
    ['Windows lines', latin('a\r\nx\r\ny\r\nc\r\n'), [['b1\nb2', 'x\ny']], latin('a\r\nb1\r\nb2\r\nc\r\n')],
    ['both kinds of lines', latin('a\r\nb\nx\nc\r\n'), [['w\n', 'x\n']], latin('a\r\nb\nw\nc\r\n')],
    ['both kinds, and not clear which', latin('a\r\nb\nxc'), [['1\n2', 'x']], undefined],
    ['the whole file', latin('new\n'), [['old\n', 'new\n']], latin('old\n')],
    ['a new file', latin('new\n'), [[null, 'new\n']], null],
    ['an empty one', latin('new\n'), [['', 'new\n']], latin(''), madeNew],
    ['new or empty', latin('new\n'), [['', 'new\n']], undefined],
    ['nothing said about it', latin('new\n'), [[undefined, 'new\n']], undefined],
    ['the text is there twice', latin('x x'), [['y', 'x']], undefined],
    ['twice, but with the line', latin('x\nx\n'), [['y', 'x', 2]], latin('x\ny\n')],
    ['text that could not be read', latin('new'), [['caf\uFFFD', 'new']], undefined],
    ['a deleted file', null, [['old\n', '']], latin('old\n')],
    ['no edit of it', latin('x'), [], undefined],
  ] as [string, Buffer | null, [string | null | undefined, string, number?][], Buffer | null | undefined, (() => boolean)?][])
    assert.deepEqual(back(now, places, made), was, name);
});

test('rewind: an edit that is faster than the look at the file is worked out, and what is not sure stays as it is', async (t) => {
  const { cwd, session } = await start(t, {}, {}, undefined, { madeNew: () => false });
  const names = ['empty.py', 'latin.txt', 'twice.txt', 'unsure.txt'].map((f) => path.join(cwd, f));
  const [empty, latin, twice, unsure] = names;
  // As if they were read too late: the edit is there already, and changes nothing.
  const late = (file: string, oldText: string, newText: string, toolCallId = file) => [
    { update: { sessionUpdate: 'tool_call', toolCallId, kind: 'edit', status: 'in_progress', locations: [{ path: file }], content: [{ type: 'diff', path: file, oldText, newText }] } },
    { update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' } },
  ];
  fs.writeFileSync(empty, 'x\n');
  fs.writeFileSync(latin, Buffer.from('caf\xe9\ntwo\r\n', 'latin1'));
  fs.writeFileSync(twice, 'one\n2\nthree\n4\n');
  fs.writeFileSync(unsure, 'a a');
  const edited: unknown[] = [];
  session.on('edited', (file, was) => edited.push([path.basename(file), was]));
  await new Promise<void>((resolve) => {
    session.once('turnEnd', () => resolve());
    const steps = [late(empty, '', 'x\n'), late(latin, 'one', 'two'), late(twice, 'two', '2'), late(twice, 'four', '4', 'again'), late(unsure, 'b', 'a')];
    session.send(JSON.stringify(steps.flat()), undefined, undefined, 'late');
  });
  assert.deepEqual(edited.slice(0, 2), [
    ['empty.py', ''],
    ['latin.txt', 'caf\uFFFD\none\n'],
  ]);
  assert.deepEqual(await session.rewindFiles('late', false), { canRewind: true, filesChanged: [empty, latin, twice], skippedLinks: 1 });
  assert.deepEqual(
    names.map((f) => fs.readFileSync(f, 'latin1')),
    ['', 'caf\xe9\none\r\n', 'one\ntwo\nthree\nfour\n', 'a a'],
  );
});

test('rewind: a deleted file can be run again, a deleted link comes back, and another window loses nothing', (t) => {
  const dir = folder(t);
  const [run, link, other] = ['gradlew', 'link', 'other.txt'].map((f) => path.join(dir, f));
  fs.writeFileSync(run, '#!/bin/sh\n', { mode: 0o755 });
  fs.chmodSync(run, 0o755);
  fs.symlinkSync('gradlew', link);
  fs.writeFileSync(other, 'was');
  const [here, there] = [new Checkpoints(dir), new Checkpoints(dir)];
  here.sent('1', 'hi');
  there.sent('2', 'hello');
  there.keep(other);
  here.keep(link, true);
  here.keep(run, true);
  for (const f of [run, link]) fs.rmSync(f);
  fs.writeFileSync(other, 'now');
  assert.deepEqual(new Checkpoints(dir).rewind('1', true).filesChanged, [run, other, link]);
  assert.equal(fs.existsSync(run), false, 'a preview changes nothing');
  assert.deepEqual(new Checkpoints(dir).rewind('1', false).filesChanged, [run, other, link]);
  assert.deepEqual([fs.statSync(run).mode & 0o777, fs.readlinkSync(link), fs.readFileSync(other, 'utf8')], [0o755, 'gradlew', 'was']);
  // Something else has that name now.
  fs.rmSync(link);
  fs.writeFileSync(link, 'mine');
  assert.deepEqual(new Checkpoints(dir).rewind('1', false), { canRewind: true, filesChanged: [], skippedLinks: 1 });
  assert.equal(fs.readFileSync(link, 'utf8'), 'mine');
});

test('rewind: equal messages are told apart by what was said before them', (t) => {
  const c = new Checkpoints(folder(t));
  const session = (c as any).session;
  c.sent('1', 'fix it');
  c.sent('2', 'continue', 'fix it');
  const ids = (...texts: string[]) => sentIds(session, texts, (s) => s);
  assert.deepEqual(ids('fix it', 'continue'), ['1', '2']);
  assert.deepEqual(ids('fix it', 'continue', 'continue'), ['1', '2', undefined], 'the last one was typed in the terminal');
  c.sent('3', 'continue', 'thanks');
  assert.deepEqual(ids('continue', 'fix it', 'continue', 'thanks', 'continue'), [undefined, '1', '2', undefined, '3']);
  // Without the one before, as after a change of what the agent keeps.
  assert.deepEqual(ids('something', 'continue'), [undefined, '3']);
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
    { type: 'shell', id: '1', status: 'running', command: 'cd /b && npm start', canPromoteToBackground: true },
    { type: 'shell', id: '2', status: 'running', command: 'npm start', canPromoteToBackground: true },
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
  asked.length = 0;
  // It leaves out the way to the folder where it is.
  for (const command of ['cd /b && npm start', 'cd "/a b" && npm start', 'cd /a\\ b; npm start', 'npm start']) await tasks.shells!.background!({ callId: 'c', command });
  assert.deepEqual(
    asked.map(([, p]) => (p as { id: string }).id),
    ['1', '2', '2', '2'],
  );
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

test('Copilot: a test and the list of models do without the extension', () => {
  const side = (more: object) =>
    (agents.copilot.session({ cwd: '/tmp', permissionMode: 'ask', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined, ...more }, readConfig()) as any).profile.side;
  assert.equal(side({ brief: true }), undefined);
  const chat = side({});
  assert.ok(chat);
  chat.close();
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
  opencode: (server, tool, rawInput) => {
    const call = { toolCallId: '1', kind: 'other', name: `${server}_${tool}`, title: `${server}_${tool}`, rawInput: { ...rawInput } };
    return { call, asked: call };
  },
  pi: (server, tool, input) => {
    const call = { toolCallId: '1', kind: 'other', title: `${server}: ${tool}`, rawInput: { ...input }, _meta: { antiphon: { server, tool, input } } };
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
    // The user's own settings of the agent can allow every tool of MCP servers, and then it doesn't ask.
    const call = async () => {
      const count = s.asked.length;
      const answer = await (s.session as any).tools.answer({ method: 'tools/call', params: { name: 'workflows_save', arguments: idea } }, () => {});
      return [s.asked.length - count, answer.isError ?? false, answer.content[0].text];
    };
    assert.deepEqual(await call(), [0, true, 'Read-only mode is on, so nothing is saved. Tell the user, and do not try it in another way.']);
    await s.session.setPermissionMode('auto');
    assert.deepEqual(await call(), [1, false, 'ok']);
    s.answer = 'no';
    assert.deepEqual(await call(), [1, true, 'The user said no.']);
  });
}

const tool = (name: string, run: (input: never) => Promise<string>, input: z.ZodObject = z.object({})): AgentTool => ({ name, description: `About ${name}`, input, run }) as AgentTool;

test('tools by text: calls run in order, and only the answers that matter come back', async () => {
  const done: string[] = [];
  let [allow, readOnly, asked] = [false, false, 0];
  const tools = [
    tool('workflows_list', async () => (await tick(30), done.push('list'), 'None yet')),
    tool('workflows_save', async () => (done.push('save'), 'Saved')),
    tool('board_start_card', async () => (done.push('card'), 'On the board'), z.object({ title: z.string() })),
  ];
  const calls = new TextCalls({ tools: () => tools, shown: () => () => {}, ask: async () => (asked++, { answer: allow ? 'yes' : 'no' }), readOnly: () => readOnly, changed: () => {} });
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
  readOnly = true;
  calls.call({ tool: 'workflows_save' });
  assert.match((await calls.answers())!, /Read-only mode is on/);
  assert.deepEqual([asked, done.filter((x) => x === 'save').length], [2, 1]);
  calls.call({ tool: 'workflows_list' });
  const stopped = calls.answers();
  calls.stopAll();
  assert.equal(await stopped, undefined);
});

test('tools: what an agent is told names the server, or how to write a call without one', () => {
  assert.doesNotMatch(toolsNote(ourTools({ workflows: {} as never }, 'copilot'), 'ask', undefined, []), /background/, 'where none can be started');
  const tools = ourTools({ workflows: { start: async () => '' } as never, board: {} as never }, 'copilot');
  assert.deepEqual(
    tools.map((x) => x.name),
    ['workflows_list', 'workflows_how_to_create', 'workflows_save', 'workflows_use', 'workflows_start', 'board_start_card', 'board_finish_card', 'board_task_card'],
  );
  const other = { ref: 'tester', description: 'Tests\nall', by: { agent: 'codex' as const, model: 'm', effort: '' } };
  const byServer = toolsNote(tools, 'the `ask_user` tool', 'antiphon-1', [other]);
  assert.match(byServer, /MCP server `antiphon-1`: `workflows_list`/);
  assert.doesNotMatch(byServer, /writing this block into your reply, as normal text/);
  assert.match(byServer, /tester, with Codex: Tests all\n {2}`\{"with":"codex","agent":"tester","model":"m"/);
  const byText = toolsNote(tools, 'the `ask_user` tool', undefined, []);
  assert.match(byText, /\{"tool": "<name>", "input": \{\}\}/);
  assert.match(byText, /`workflows_save`: [^]*Input: \{"type":"object"/);
  assert.ok(byText.length < 9600, `${byText.length} letters are sent with the first message`);
  assert.equal(toolsNote([], '', undefined, []), '');
});
