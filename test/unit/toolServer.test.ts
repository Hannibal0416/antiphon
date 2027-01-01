import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { ClaudeSession } from '@antiphon/core/agents/claude/claudeSession';
import { NOISE } from '@antiphon/core/agents/copilot/copilot';
import type { ToolInfo } from '@antiphon/core/agents/acp/protocol';
import { ToolServer } from '@antiphon/core/agents/acp/toolServer';
import { askTool } from '@antiphon/core/assistants/askTool';
import type { ToolCall } from '@antiphon/shared/types';
import { start } from '../helpers/acp';

test('an agent reaches the tools through the helper, until the conversation is closed', async (t) => {
  const asked: string[] = [];
  const server = new ToolServer(
    [
      askTool({
        ask: async (name, question) => {
          asked.push(`${name}: ${question}`);
          if (name === 'nobody') throw new Error('there is no assistant called nobody');
          return 'Tabs.\nAlways.';
        },
      }),
    ],
    async () => undefined,
  );
  t.after(() => server.close());
  const entry = await server.open();
  const socket = entry.env.find((e) => e.name === 'ANTIPHON_TOOLS')!.value;
  assert.equal(fs.statSync(path.dirname(socket)).mode & 0o777, 0o700, 'nobody else can reach it');

  // As an agent does it.
  const agent = spawn(entry.command, entry.args, { env: Object.fromEntries(entry.env.map((e) => [e.name, e.value])), stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => agent.kill());
  const ended = new Promise((resolve) => agent.on('exit', resolve));
  const lines = createInterface({ input: agent.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const say = async (method: string, params?: object) => {
    agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`);
    const answer = JSON.parse((await lines.next()).value!);
    assert.equal(answer.id, id);
    return answer.result ?? answer.error;
  };
  const call = (args: object, name = 'ask') => say('tools/call', { name, arguments: args });
  assert.equal((await say('server/discover')).code, -32601, 'something newer than this');
  assert.equal((await say('initialize', { protocolVersion: '2025-11-25' })).protocolVersion, '2025-11-25');
  agent.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\nno JSON\n');
  assert.equal(server.known, false, 'it may never ask for them');
  const [tool] = (await say('tools/list')).tools;
  assert.deepEqual([tool.name, Object.keys(tool.inputSchema.properties), tool.inputSchema.required, server.known], ['ask', ['assistant', 'question'], ['assistant', 'question'], true]);
  assert.deepEqual(await call({ assistant: 'keeper', question: 'Tabs or\nspaces? ä' }), { content: [{ type: 'text', text: 'Tabs.\nAlways.' }] });
  assert.deepEqual(await call({ assistant: 'nobody', question: 'x' }), { content: [{ type: 'text', text: 'That did not work: there is no assistant called nobody' }], isError: true });
  assert.match((await call({ assistant: 'keeper' })).message, /question/);
  assert.match((await call({}, 'delete')).message, /no tool delete/);
  assert.deepEqual(asked, ['keeper: Tabs or\nspaces? ä', 'nobody: x']);

  server.close();
  assert.equal(await ended, 0, 'the helper ends with it');
  assert.equal(fs.existsSync(path.dirname(socket)), false);
});

test('only our own tool is used without asking the user, also in read-only mode', async (t) => {
  const mcpTool = ({ rawInput: r }: ToolInfo) => (typeof r === 'object' ? { server: r.ServerName, tool: r.ToolName, input: r.Arguments } : undefined);
  const a = await start(t, { assistants: { ask: async () => 'Yes' } }, {}, process.execPath, { mcpTool });
  assert.equal(a.session.askTool, undefined, 'this one never asked for the tools');
  const seen: ToolCall[] = [];
  a.session.on('tool', (c) => seen.push(c));
  const { name } = (a.session as any).tools as ToolServer;
  let id = 0;
  const call = (ServerName: string, ToolName = 'ask') => ({
    tool: { toolCallId: `${++id}`, kind: 'execute', title: 'MCP Tool ask', rawInput: { ServerName, ToolName, Arguments: { assistant: 'keeper', question: 'Tabs?' } } },
  });
  await a.say([call(name)]);
  assert.deepEqual([a.asked.length, seen[0].name, seen[0].summary], [0, 'mcp__assistants__ask', 'keeper: Tabs?']);
  await a.say([call('antiphon'), call(name, 'delete')]);
  assert.deepEqual([a.asked.length, seen.at(-1)!.name], [2, 'Bash']);
  await a.session.setPermissionMode('readOnly');
  await a.say([call(name)]);
  assert.match(a.text, /allow_once/);
});

test('an app that the user allowed is used without asking again, but not in read-only mode', async (t) => {
  const mcpTool = ({ rawInput: r }: ToolInfo) => (typeof r === 'object' ? { server: r.ServerName, tool: r.ToolName, input: r.Arguments } : undefined);
  const entry = (name: string, isApp?: true) => ({ name, command: 'x', args: [], env: {}, ...(isApp && { isApp }) });
  const servers = { entries: async () => [entry('workflow-ask', true), entry('workflow-other')], mayUse: () => true };
  const a = await start(t, { servers }, {}, process.execPath, { mcpTool });
  let id = 0;
  const call = (ServerName: string) => ({ tool: { toolCallId: `${++id}`, kind: 'other', title: 'MCP Tool click', rawInput: { ServerName, ToolName: 'click', Arguments: { row: 1 } } } });
  await a.say([call('workflow-ask')]);
  assert.equal(a.asked.length, 0);
  await a.say([call('workflow-other')]);
  assert.equal(a.asked.length, 1, 'an MCP server asks as before');
  await a.session.setPermissionMode('readOnly');
  await a.say([call('workflow-ask')]);
  assert.equal(a.asked.length, 1);
  assert.match(a.text, /reject/);
});

test('Claude: the same, for the lead and the agents that may use it', async () => {
  const given: any[] = [];
  const session: any = new ClaudeSession({
    cwd: '/tmp',
    permissionMode: 'ask',
    servers: { entries: async () => [], mayUse: (server: string, agent?: string) => agent === 'researcher' && server.startsWith('workflow-') },
  } as any);
  session.query = { setMcpServers: async (s: any) => (given.push(s), { errors: {} }) };
  await session.setServers([
    { name: 'workflow-ask', command: 'x', args: [], env: {}, isApp: true },
    { name: 'workflow-other', command: 'x', args: [], env: {} },
  ]);
  assert.deepEqual(Object.keys(given[0]['workflow-ask']).sort(), ['args', 'command', 'env', 'type']);
  const decides = async (tool: string, agent_type?: string) =>
    (await session.serverIsForIt({ hook_event_name: 'PreToolUse', tool_name: `mcp__${tool}__click`, ...(agent_type && { agent_id: '1', agent_type }) })).hookSpecificOutput?.permissionDecision;
  assert.deepEqual(
    [await decides('workflow-ask', 'researcher'), await decides('workflow-ask', 'dev'), await decides('workflow-ask'), await decides('workflow-other', 'researcher')],
    ['allow', 'deny', 'deny', undefined],
  );
  session.mode = 'readOnly';
  assert.equal(await decides('workflow-ask', 'researcher'), undefined);
});

test('Copilot: that our server is blocked is not shown, but that others are is', () => {
  const blocked = (...names: string[]) => `Warning: ${names.length} MCP server${names.length > 1 ? 's were' : ' was'} blocked by policy: ${names.map((n) => `'${n}'`).join(', ')}`;
  const ours = new ToolServer([], async () => undefined);
  ours.close();
  assert.deepEqual(
    [[ours.name], ['jira'], ['jira', ours.name]].map((n) => NOISE.test(blocked(...n))),
    [true, false, false],
  );
  assert.ok(NOISE.test('Info: Operation cancelled by user'));
});

test('that an app of the workflow is blocked is said once the chat listens, as it happens while it opens', async (t) => {
  const entry = { name: 'workflow-ask', command: 'x', args: [], env: {}, isApp: true as const };
  const blocked = { FAKE_BLOCKED: '1' };
  const assistants = { ask: async () => 'Yes' };
  const a = await start(t, { assistants, servers: { entries: async () => [entry], mayUse: () => true } }, blocked);
  assert.equal(a.text, '', 'the chat would not hear it yet');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(a.text.match(/blocked by policy: .*'workflow-ask'/g)?.length, 1);
});
