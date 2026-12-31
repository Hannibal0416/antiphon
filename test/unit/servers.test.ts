import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { COPILOT_LEADS } from '@antiphon/core/agents/copilot/leading';
import { toolsOf } from '@antiphon/core/mcp/connect';
import { mcpHandlers } from '@antiphon/core/mcp/handlers';
import { listServers, readyServers, saveServer } from '@antiphon/core/mcp/servers';
import { workflowOf } from '@antiphon/core/workflows/helper';
import { packWorkflow, readPackage, viewPackage, writePackage } from '@antiphon/core/workflows/package';
import { wordsOf } from '@antiphon/shared/mcp/api';
import type { Workflow } from '@antiphon/shared/workflows/api';
import { leadBrief } from '@antiphon/shared/workflows/brief';
import { cleanWorkflow, findErrors, newMember } from '@antiphon/shared/workflows/edit';
import { allServers, forHelper, inLead, mayUse, serverPlan } from '@antiphon/shared/workflows/servers';
import { otherApp, press } from '../helpers/app';
import { fakeConversation } from '../helpers/conversation';

const SERVER = path.resolve('test/helpers/mcpServer.mjs');
const command = (more = '') => `"${process.execPath}" "${SERVER}"${more}`;
const step = (id: string, members: Workflow['steps'][0]['members'], mcp?: string[]) => ({ id, kind: 'agents' as const, title: id, instructions: '', members, ...(mcp && { mcp }) });
const FLOW: Workflow = {
  name: 'look',
  description: 'Looks',
  track: true,
  lead: { agent: '', instructions: '', mcp: ['notes'] },
  steps: [step('a', [{ ...newMember('tester'), mcp: ['playwright'] }, newMember('dev')]), step('b', [{ ...newMember('tester'), by: 'copilot' }, newMember('dev')], ['db'])],
};

test('servers: a command line is taken apart without a shell', () => {
  assert.deepEqual(wordsOf(`npx  -y "a b" 'c"d' e\\ f ""`), ['npx', '-y', 'a b', 'c"d', 'e f', '']);
  assert.deepEqual(wordsOf('echo $(whoami); ls'), ['echo', '$(whoami);', 'ls']);
  assert.deepEqual([wordsOf('a "b'), wordsOf('  ')], [undefined, []]);
});

test('servers: those of an agent, its step and the lead add up, and nobody else gets one', () => {
  const plan = serverPlan(FLOW)!;
  assert.deepEqual(
    [allServers(plan).sort(), inLead(plan).sort()],
    [
      ['db', 'notes', 'playwright'],
      ['db', 'notes', 'playwright'],
    ],
  );
  assert.deepEqual(forHelper(plan, 2, 'tester', 'copilot').sort(), ['db', 'notes']);
  assert.deepEqual(forHelper(plan, 2, 'stranger', 'copilot'), ['notes']);
  assert.deepEqual(forHelper(plan, 0, 'tester', 'copilot').sort(), ['db', 'notes'], 'without the number of a step');
  assert.deepEqual(
    [mayUse(plan, 'playwright'), mayUse(plan, 'playwright', 'tester'), mayUse(plan, 'playwright', 'dev'), mayUse(plan, 'db', 'dev'), mayUse(plan, 'notes', 'x')],
    [false, true, false, true, true],
  );
  assert.equal(serverPlan({ ...FLOW, lead: { agent: '', instructions: '' }, steps: [step('a', [newMember('dev')])] }), undefined);
});

test('servers: the lead is told who gets which, and nothing changes for a workflow without any', () => {
  const text = leadBrief(FLOW);
  assert.match(text, /You may use `workflow-notes` yourself/);
  assert.match(text, /- `tester`: MCP servers: `workflow-playwright`\./);
  assert.match(text, /- `dev`: MCP servers: `workflow-db`\./);
  assert.match(leadBrief(FLOW, COPILOT_LEADS), /MCP servers: `workflow-playwright`/);
  const without = { ...FLOW, lead: { agent: '', instructions: '' }, steps: [step('a', [newMember('dev')])] };
  assert.doesNotMatch(leadBrief(without), /MCP server/);
});

test('servers: only names are kept in a workflow, and in a folder for others', (t) => {
  const bad = cleanWorkflow({ ...FLOW, lead: { mcp: ['x`y', 3, 'ok', 'ok'] }, steps: [{ ...FLOW.steps[0], mcp: 'no' }] })!;
  assert.deepEqual([bad.lead.mcp, bad.steps[0].mcp], [['x`y', 'ok'], undefined]);
  assert.match(findErrors(bad).join(), /Team lead: "x`y" can't be the name of an MCP server/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-servers-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const places = { cwd: dir, configDir: path.join(dir, 'claude') };
  const { files, needs } = packWorkflow(places, FLOW);
  assert.ok(needs.includes('the MCP server playwright'));
  writePackage(path.join(dir, 'out'), files);
  const back = readPackage(path.join(dir, 'out'));
  assert.deepEqual([back.workflow.lead.mcp, back.workflow.steps.map((s) => s.mcp), back.workflow.steps[0].members[0].mcp], [['notes'], [undefined, ['db']], ['playwright']]);
  assert.deepEqual(
    viewPackage(places, back)
      .needs.filter((n) => n.includes('MCP'))
      .sort(),
    ['the MCP server db', 'the MCP server notes'],
  );
  const made = workflowOf({ name: 'x', description: '', steps: [{ title: 'A', agents: [{ agent: 'dev', task: '', mcp: ['playwright'] }] }] });
  assert.deepEqual(made.steps[0].members[0].mcp, ['playwright']);
});

test('servers: started only once the user allowed the command and gave the key, which is in no file', async (t) => {
  const app = otherApp(t);
  assert.throws(() => saveServer({ name: 'Bad name', command: 'x', keys: [] }), /lower case/);
  assert.throws(() => saveServer({ name: 'x', command: './here.sh', keys: [] }), /whole path/);
  assert.throws(() => saveServer({ name: 'x', command: 'a "b', keys: [] }), /command/);
  assert.throws(() => saveServer({ name: 'x', command: 'a', keys: ['A B'] }), /keys/);
  saveServer({ name: 'mine', command: command(), keys: ['TOKEN'] });
  await assert.rejects(readyServers(['mine'], '/tmp'), /didn't allow the MCP server mine/);
  app.answers.push(press('Allow'));
  await assert.rejects(readyServers(['mine'], '/tmp'), /needs TOKEN/);
  app.answer = () => 'secret-7';
  const asked = app.asked.length;
  const [entry] = await readyServers(['mine'], '/tmp');
  assert.equal(app.asked.length, asked, 'it was allowed already');
  assert.deepEqual([entry.name, entry.command, entry.args, entry.env.TOKEN], ['workflow-mine', process.execPath, [SERVER], 'secret-7']);
  assert.ok(entry.env.PATH);
  assert.doesNotMatch(fs.readFileSync(path.join(os.homedir(), '.antiphon/mcp.json'), 'utf8'), /secret-7/);
  assert.deepEqual(
    (await listServers()).map((s) => [s.name, s.builtIn, s.allowed]),
    [
      ['mine', false, true],
      ['playwright', true, false],
    ],
  );
  // Another command under the same name is asked about again.
  saveServer({ name: 'mine', command: command(' --fail'), keys: ['TOKEN'] });
  app.answers.push(press('Allow'));
  await assert.rejects(readyServers(['mine'], '/tmp'), /mine doesn't start: it stopped right away \(exit code 3\): the token <TOKEN> is wrong/);
  await assert.rejects(readyServers(['nobody'], '/tmp'), /nobody isn't set up on this Mac/);
  const h = mcpHandlers({ cwd: () => '/tmp', setupChanged() {}, changed() {} });
  app.answers.push(press('Remove'));
  assert.deepEqual(
    (await h['mcp.remove']({ name: 'mine' })).map((s) => s.name),
    ['playwright'],
  );
  assert.equal([...app.kept.values()].includes('secret-7'), false, 'its key is gone too');
});

test('servers: one that never answers, or is not there, is given up', async () => {
  const entry = { name: 'x', command: process.execPath, args: [SERVER, '--quiet'], env: {} };
  await assert.rejects(toolsOf(entry, '/tmp', 300), /did not answer/);
  await assert.rejects(toolsOf({ ...entry, command: 'antiphon-has-no-such-program' }, '/tmp'), /was not found/);
});

test('servers: a conversation gets those of its workflow, once, and none in a regular chat', async (t) => {
  const { conversation, sent } = fakeConversation();
  t.after(() => conversation.dispose());
  const inside = conversation as any;
  const started: any[] = [];
  const old = inside.session;
  const { claude } = inside.agents;
  claude.session = (options: any) => {
    const s = Object.assign(Object.create(old), {
      on: () => s,
      contextUsage: async () => ({}),
      supportedModels: async () => [],
      supportedCommands: async () => [],
      start: async () => void started.push(await options.servers.entries()),
    });
    return s;
  };
  const asked: string[][] = [];
  conversation.readyServers = async (names) => (asked.push(names), names.map((n) => ({ name: `workflow-${n}`, command: n, args: [], env: {} })));
  const plan = serverPlan({
    ...FLOW,
    lead: { agent: '', instructions: '' },
    steps: [
      step('a', [
        { ...newMember('tester'), mcp: ['playwright'] },
        { ...newMember('dev'), by: 'copilot', mcp: ['db'] },
      ]),
    ],
  })!;
  let team: any = { name: 'look', brief: 'Look', track: { name: '/look', steps: [], offBoard: true }, servers: plan };
  conversation.team = () => team;
  await conversation.sendText('go');
  await conversation.sendText('go on');
  assert.deepEqual([started.map((l) => l.map((e: any) => e.name)), asked], [[['workflow-playwright']], [['playwright', 'db']]], 'all are tried, and it gets its own');
  // In the middle of a turn: this one can't take them yet.
  team = { ...team, servers: serverPlan(FLOW) };
  assert.match((await conversation.serversSwitched())!, /only with the next message/);
  const given: string[][] = [];
  inside.session.setServers = async (l: any[]) => void given.push(l.map((e) => e.name).sort());
  assert.equal(await conversation.serversSwitched(), undefined);
  assert.deepEqual(given, [['workflow-db', 'workflow-notes', 'workflow-playwright']]);
  team = undefined;
  await conversation.sendText('bye');
  assert.deepEqual([started.length, started[1], sent.length], [2, [], 3]);
  // One that can't be had: nothing is sent.
  const errors: string[] = [];
  conversation.on('error', (e) => errors.push(e));
  team = { name: 'look', brief: 'Look', servers: plan };
  conversation.readyServers = async () => {
    throw new Error('the MCP server db is gone');
  };
  await conversation.sendText('go');
  assert.match(errors.join(), /the MCP server db is gone/);
  assert.equal(sent.length, 3);
});
