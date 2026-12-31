import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { Conversation } from '@antiphon/core/conversation';
import { readyServers } from '@antiphon/core/mcp/servers';
import type { ServerPlan } from '@antiphon/shared/workflows/servers';
import { otherApp, press } from '../helpers/app';
import { INSTALLED, talkTo, until } from '../helpers/programs';
import { claudeIsInstalled, standInClaude } from '../helpers/standInClaude';

/** The real server of Playwright, which npx downloads, in a browser that nobody sees. */
const SERVER = { name: 'browser', command: 'npx -y @playwright/mcp@latest --headless --isolated', keys: [] };
const PAGE = 'data:text/html,<title>The sea</title><h1>Waves</h1>';
const TRACK = { name: '/look', steps: [{ title: 'Look', agents: ['general-purpose'] }], offBoard: true };

function setUp(t: TestContext) {
  const app = otherApp(t);
  app.answers.push(press('Allow'));
  Object.assign(app.host, { root: path.resolve('dist/vscode') });
  const dir = path.join(os.homedir(), '.antiphon');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify([SERVER]));
}
/** The real Claude Code, with a stand-in for Anthropic's API. */
async function talkToClaude(t: TestContext, ...[agentsAtOnce, answer, last, talk]: Parameters<typeof standInClaude>) {
  setUp(t);
  for (const name of Object.keys(process.env)) if (/^(?:CLAUDE|ANTHROPIC)/.test(name)) delete process.env[name];
  const api = await standInClaude(agentsAtOnce, answer, last, talk);
  Object.assign(process.env, { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'none', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', NO_PROXY: '127.0.0.1' });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-mcp-')));
  const c = new Conversation(dir, async () => 'yes', agents);
  c.useAgent('claude', false);
  (c as any).replyMode = 'text';
  c.readyServers = readyServers;
  const errors: string[] = [];
  c.on('error', (e) => errors.push(e));
  t.after(async () => {
    await c.detach();
    c.dispose();
    api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const say = async (text: string) => {
    const done = new Promise((resolve) => c.once('assistantEnd', resolve));
    await c.sendText(text);
    await done;
  };
  return { c, api, errors, say };
}

const plan = (lead: string[], mcp: string[]): ServerPlan => ({ lead, steps: [[{ agent: 'general-purpose', mcp }]] });

for (const id of INSTALLED) {
  test(`${id}: opens a page with the MCP server of a workflow, and has it no more in a regular chat`, async (t) => {
    setUp(t);
    const { c, words, seen, say, model } = await talkTo(t, id);
    c.readyServers = readyServers;
    let team: object | undefined = { name: 'look', brief: 'Look at the page.', track: TRACK, servers: plan(['browser'], ['browser']) };
    c.team = () => team as never;
    const answer = await say(words.mcp('workflow-browser', 'browser_navigate', { url: PAGE }));
    assert.match(answer, /The sea/, JSON.stringify([answer, seen.errors, seen.infos]));
    assert.ok(seen.asked.length, 'the user is asked, as for every tool');
    assert.deepEqual(seen.errors, []);
    team = undefined;
    await say('hello');
    assert.doesNotMatch(JSON.stringify(model.tools) + model.last.split('hello').at(-1), /workflow-browser/);
  });
}

test('claude: the server is there for the agent that it is named for, also if the workflow begins in the middle of a turn', { skip: !claudeIsInstalled() }, async (t) => {
  const { c, errors, say } = await talkToClaude(
    t,
    0,
    () => 'report',
    'All done.',
    () => 'ok',
  );
  const servers = async () => ((await (c as any).session.query.mcpServerStatus()) as { name: string; status: string }[]).filter((s) => s.name.startsWith('workflow-') || s.name === 'team');
  await say('hello');
  assert.deepEqual([(await servers()).map((s) => s.name), errors], [['team'], []]);
  let team: object | undefined = { name: 'look', brief: 'Look.', track: TRACK, servers: plan([], ['browser']) };
  c.team = () => team as never;
  assert.equal(await c.serversSwitched(), undefined);
  assert.deepEqual(
    (await servers()).map((s) => [s.name, s.status]).sort(),
    [
      ['team', 'connected'],
      ['workflow-browser', 'connected'],
    ],
    'ours are still there',
  );
  const may = (agent?: string) => (c as any).session.opts.servers.mayUse('workflow-browser', agent);
  assert.deepEqual([may(), may('general-purpose'), may('Explore')], [false, true, false]);
  await say('go');
  assert.deepEqual((await servers()).map((s) => s.name).sort(), ['team', 'workflow-browser']);
  team = undefined;
  await say('bye');
  assert.deepEqual([(await servers()).map((s) => s.name), errors], [['team'], []]);
});

for (const [who, mcp, expected] of [
  ['its subagent uses it', ['browser'], /The sea/],
  ['a subagent that it is not named for is refused', [], /gives the MCP server workflow-browser to other agents/],
] as const) {
  test(`claude: ${who}`, { skip: !claudeIsInstalled() }, async (t) => {
    const calls = { ToolSearch: { query: 'select:mcp__workflow-browser__browser_navigate' }, 'mcp__workflow-browser__browser_navigate': { url: PAGE } };
    const { c, api, errors, say } = await talkToClaude(t, 1, (_, time) => {
      const call = Object.entries(calls)[time - 1];
      return call ? { tool: call[0], input: call[1] } : 'report';
    });
    const servers: ServerPlan = {
      lead: [],
      steps: [
        [
          { agent: 'general-purpose', mcp: [...mcp] },
          { agent: 'Explore', mcp: ['browser'] },
        ],
      ],
    };
    c.team = () => ({ name: 'look', brief: 'Look.', track: TRACK, servers }) as never;
    await say('go');
    await until(
      () => !c.busy && expected.test(api.gave.get(1) ?? ''),
      () => `the answer, which is ${JSON.stringify([...api.gave, errors])}`,
      20_000,
    );
    assert.deepEqual(errors, []);
  });
}
