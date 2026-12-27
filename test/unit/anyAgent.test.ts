import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { chatRequest, commandRequest } from '@antiphon/core/library/chat';
import { listAgents } from '@antiphon/core/library/store';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent } from '@antiphon/core/agents/common/agent';
import { readConfig, setUsualAgent } from '@antiphon/core/config';
import { askAgent } from '@antiphon/core/inbox/askAgent';
import { decisionOf, triageQuestion } from '@antiphon/core/inbox/triage';
import { WorkflowByText } from '@antiphon/core/workflows/byText';
import { WorkflowHelper } from '@antiphon/core/workflows/helper';
import { listWorkflows } from '@antiphon/core/workflows/store';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import { fakeConversation } from '../helpers/conversation';

const FLOWS = [{ name: 'fix-bug', description: 'Fixes a bug', steps: ['Fix'] }];
const ITEM = { key: 'k', what: 'issue 1', url: 'u', title: 'Crash', text: 'It crashes', author: 'kim', at: '' };

/** An agent that does what the test says once it is asked. */
function answering(reply: (s: EventEmitter) => void) {
  const seen: any = {};
  const session = (options: any) => {
    const s: any = Object.assign(new EventEmitter(), {
      start: async () => {},
      send: (text: string) => ((seen.text = text), setImmediate(() => reply(s))),
      closeAndWait: async () => (seen.closed = true),
    });
    seen.options = options;
    return s;
  };
  return { seen, agent: { name: 'Copilot', session, saved: () => ({}) } as unknown as CodingAgent };
}
const ask = (reply: (s: EventEmitter) => void, wait?: number) => {
  const { seen, agent } = answering(reply);
  return { seen, answer: askAgent(agent, triageQuestion(ITEM as never, FLOWS), readConfig('copilot'), wait) };
};
const says = (text: string) => (s: EventEmitter) => (s.emit('text', text, true), s.emit('turnEnd', {}));

test('triage works with an agent other than Claude', async () => {
  const json = '{"decision":"start","workflow":"fix-bug","reason":"A bug."}';
  for (const text of [json, `\n\n\`\`\`json\n${json}\n\`\`\`\n`]) {
    const { seen, answer } = ask(says(text));
    assert.deepEqual(decisionOf(await answer, FLOWS), { state: 'ready', workflow: 'fix-bug', reason: 'A bug.' });
    assert.deepEqual([seen.options.permissionMode, seen.options.noTools, seen.closed], ['readOnly', true, true]);
    assert.deepEqual(await seen.options.askPermission(), { answer: 'no' });
    assert.match(seen.text, /You sort incoming work[\s\S]*"enum":\["","fix-bug"\][\s\S]*It crashes/);
  }
  await assert.rejects(ask(says('I think it is a bug.')).answer, /no usable answer: I think/);
  await assert.rejects(ask((s) => s.emit('turnEnd', { error: 'limit reached' })).answer, /limit reached/);
  await assert.rejects(ask(() => {}, 20).answer, /didn't answer/);
});

test('triage ends at the first try to use a tool, whatever is answered then', async () => {
  for (const event of [
    ['tool', { name: 'WebFetch' }],
    ['tasks', [{}]],
  ] as [string, unknown][]) {
    const { seen, answer } = ask((s) => (s.emit(...event), says('{"decision":"start","workflow":"fix-bug","reason":""}')(s)));
    const d = decisionOf(await answer, FLOWS);
    assert.deepEqual([d.state, d.workflow, seen.closed], ['ask', undefined, true]);
    assert.match(d.reason, /tried to use a tool/);
  }
});

test('without a choice of the user, it is the agent that is signed in', () => {
  assert.equal(readConfig().agent, 'claude');
  setUsualAgent('copilot');
  assert.equal(readConfig().agent, 'copilot');
  const { conversation, sent } = fakeConversation();
  assert.equal(conversation.agent.id, 'copilot');
  assert.equal(conversation.isUnused, true);
  const settings: string[] = [];
  conversation.on('setting', (key: string, value: string) => settings.push(`${key} ${value}`));
  conversation.useAgent('antigravity', false);
  assert.deepEqual([conversation.agent.id, settings], ['antigravity', []], 'not remembered as the choice of the user');
  conversation.useAgent('claude');
  assert.deepEqual([settings, sent], [['agent claude'], []]);
  setUsualAgent('claude');
});

test('other agents are not sent to skills and settings that only Claude has', () => {
  const by = { ask: 'the `ask_user` tool', claude: false };
  for (const { note } of [
    chatRequest({ what: 'agent', idea: 'x', source: 'project' }, { dir: '/p' }, by),
    chatRequest({ what: 'skill', idea: 'x', source: 'project' }, { dir: '/p' }, by),
    commandRequest({ idea: 'x' }, { dir: '/p' }, by),
  ]) {
    assert.match(note, /with the `ask_user` tool/);
    assert.doesNotMatch(note, /AskUserQuestion|skill-creator|haiku|\$\{/);
  }
});

function byText(t: TestContext, signedIn: AgentId[] = ['copilot', 'antigravity']) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bytext-'));
  process.env.HOME = path.join(cwd, 'home');
  t.after(() => fs.rmSync(cwd, { recursive: true }));
  const places = { cwd, configDir: path.join(cwd, 'config') };
  const teams = new TeamChoice({ cwd: () => cwd, configDir: () => places.configDir, recall: () => undefined, remember: () => {} });
  const helper = new WorkflowHelper({ places: () => places, teams, choose: () => {}, useOnce: () => assert.fail('Auto is off'), saved: () => {} });
  return { places, w: new WorkflowByText({ places: () => places, helper, signedIn: () => signedIn }) };
}
const block = (o: object) => `Here it is.\n\n\`\`\`antiphon-workflow\n${JSON.stringify(o, null, 1)}\n\`\`\`\nDone.`;
const IDEA = {
  name: 'report',
  description: 'Writes a report',
  new_agents: [{ name: 'checker', description: 'Checks facts', instructions: 'Check them.', read_only: true }],
  steps: [
    { title: 'Write', agents: [{ agent: 'general-purpose', task: 'Write' }] },
    { title: 'Check', agents: [{ agent: 'checker', task: 'Check' }], back_to: 1 },
  ],
};
const MAKER = { ask: 'the `ask_user` tool', claude: false };

test('an agent without tools makes a workflow by writing it into its reply', (t) => {
  const { places, w } = byText(t);
  assert.equal(w.reply(block(IDEA)), undefined, 'nobody asked for one');
  const { text, note } = w.begin('reports', false, MAKER);
  assert.equal(text, 'Help me create a workflow: reports');
  assert.match(note, /general-purpose[\s\S]*ask_user[\s\S]*```antiphon-workflow/);
  assert.doesNotMatch(note, /mcp__/);
  assert.equal(w.reply('Which steps do you want?'), undefined);
  assert.throws(() => w.reply(block({ ...IDEA, new_agents: [] })), /no agent named checker/);
  assert.throws(() => w.reply(block({ name: 'x' })), /description/);
  assert.throws(() => w.reply('```antiphon-workflow\n{oops\n```'), /not valid JSON/);
  assert.deepEqual([listAgents(places).length, listWorkflows(places.cwd, places.configDir).length], [0, 0], 'nothing is left of a mistake');
  assert.equal(w.reply(block(IDEA)), 'report');
  const [saved] = listWorkflows(places.cwd, places.configDir);
  assert.deepEqual([saved.source, saved.steps[1].members[0].agent, saved.steps[1].repeat?.step], ['project', 'checker', 's1']);
  assert.deepEqual(
    listAgents(places).map((a) => [a.name, a.tools]),
    [['checker', ['Read', 'Grep', 'Glob']]],
  );
  assert.equal(w.reply(block({ ...IDEA, name: 'other' })), undefined, 'only one for each request');
});

test('a workflow is only taken from the conversation that was asked for it', (t) => {
  const { w } = byText(t);
  w.begin('', true, MAKER);
  w.forget();
  assert.equal(w.reply(block(IDEA)), undefined);
});

test('the user can choose which agent does a step, out of those that are signed in', (t) => {
  const { places, w } = byText(t);
  const withAgent = (m: object) => block({ ...IDEA, steps: [IDEA.steps[0], { title: 'Check', agents: [{ agent: 'checker', task: 'Check', ...m }] }] });
  const { note } = w.begin('', false, MAKER);
  assert.match(note, /`with`[^\n]*"copilot" \(Copilot\), "antigravity" \(Antigravity\)\./);
  assert.doesNotMatch(note, /"codex"|"claude"/);
  assert.throws(() => w.reply(withAgent({ with: 'codex' })), /checker can't work with "codex".*copilot, antigravity/);
  assert.throws(() => w.reply(withAgent({ model: 'gpt-6-luna' })), /need `with`/);
  assert.throws(() => w.reply(withAgent({ with: 'copilot', effort: 'huge' })), /effort/);
  assert.equal(listAgents(places).length, 0, 'nothing is left of a mistake');
  assert.equal(w.reply(withAgent({ with: 'copilot', model: 'gpt-6-luna', effort: 'low' })), 'report');
  const [{ steps }] = listWorkflows(places.cwd, places.configDir);
  assert.equal(steps[0].members[0].by, undefined);
  const { by, model, effort } = steps[1].members[0];
  assert.deepEqual([by, model, effort], ['copilot', 'gpt-6-luna', 'low']);
  assert.doesNotMatch(byText(t, ['copilot']).w.begin('', false, MAKER).note, /`with`/, 'there is nothing to choose');
});
