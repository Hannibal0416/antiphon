import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { claude } from '@antiphon/core/agents/claude/claude';
import { compactOptions } from '@antiphon/core/agents/claude/claudeSession';
import { copilot } from '@antiphon/core/agents/copilot/copilot';
import { stripEditorNotes } from '@antiphon/core/editor/editorNote';
import type { Run } from '@antiphon/shared/runs/api';
import type { Member } from '@antiphon/shared/workflows/api';
import { emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { saveWorkflow } from '@antiphon/core/workflows/store';
import { TEAM_OFF, TeamChoice, teamNote, type Team } from '@antiphon/core/workflows/teamChoice';
import { fakeConversation } from '../helpers/conversation';
import { installPlugin } from '../helpers/plugin';

const track = { name: 'a', steps: [] };
const A: Team = { name: 'a', brief: 'Brief A', track };

function chat() {
  const t = fakeConversation();
  let team: Team | undefined;
  t.conversation.team = () => team;
  return {
    ...t,
    use: (next?: Team) => (team = next),
    /** Sends a message and returns the notes that went along. */
    async say() {
      await t.conversation.sendText('hi');
      return t.sent.at(-1)!.context;
    },
  };
}

test('a regular chat says nothing about teams', async () => {
  assert.equal(await chat().say(), undefined);
});

test('team instructions go along once, and again when they change', async () => {
  const c = chat();
  c.use(A);
  assert.match((await c.say())!, /team lead[\s\S]*Brief A/);
  assert.equal(await c.say(), undefined);
  c.use({ ...A, brief: 'Brief A, edited' });
  assert.match((await c.say())!, /edited/);
});

test('switching to regular chat tells Claude to stop leading', async () => {
  const c = chat();
  c.use(A);
  await c.say();
  c.use();
  assert.equal(await c.say(), TEAM_OFF);
  assert.equal(await c.say(), undefined);
});

test('switched on and off again before a message: Claude never hears of it', async () => {
  const c = chat();
  c.use(A);
  c.use();
  assert.equal(await c.say(), undefined);
});

test('each conversation is told, and what an earlier one was told is remembered', async () => {
  const c = chat();
  const inside = c.conversation as any;
  const session = inside.session;
  c.use(A);
  await c.say();
  c.conversation.newSession();
  inside.session = { ...session, sessionId: 'y' };
  assert.match((await c.say())!, /Brief A/);
  c.use();
  await c.conversation.attachSession('x');
  inside.session = session;
  assert.equal(await c.say(), TEAM_OFF);
});

test('Auto: the workflow that was found counts for its request, and Auto goes on', async () => {
  const c = chat();
  const inside = c.conversation as any;
  const saved: Run[] = [];
  const last = () => saved.at(-1)!;
  c.conversation.saveRun = (r) => saved.push(r);
  c.conversation.findTeam = (name) => (name === 'look' ? { name, brief: 'Brief look', track: { name: '/look', steps: [{ title: 'Search', agents: ['Explore'] }], offBoard: true } } : undefined);
  const agent = (id: string, status = 'running') => inside.showTasks(inside.session, [{ id, kind: 'agent', title: 'x', agentType: 'Explore', status, startedAt: 1, steps: [] }]);
  c.use({ name: 'Auto', auto: true, brief: 'Choose one' });
  assert.equal(await c.say(), '<agent_team>Choose one</agent_team>', 'it leads no team yet');
  agent('early');
  assert.deepEqual(saved, [], 'no run without a workflow');
  agent('early', 'completed');

  assert.throws(() => c.conversation.useOnce({ workflow: 'nope' }), /no workflow named nope/);
  c.conversation.useOnce({ workflow: 'look', request: 'Find dogs' });
  assert.match(c.info.at(-1)!, /leads look for this request/);
  agent('a');
  assert.deepEqual([last().workflow, last().request, last().state], ['/look', 'Find dogs', 'working']);
  assert.equal(await c.say(), undefined, 'nothing new to tell');
  inside.toldTeam = 'unsure'; // older messages were summarized
  assert.match((await c.say())!, /Choose one[\s\S]*Brief look/, 'also what it leads now');

  agent('a', 'completed');
  inside.tracker.turnEnded(false);
  assert.equal(last().state, 'done');
  inside.toldTeam = 'unsure';
  assert.doesNotMatch((await c.say())!, /Brief look/, 'that work is over');
  c.use();
  assert.equal(await c.say(), TEAM_OFF);
});

test('the session starts with the limit of the team, and again when it is another one', async () => {
  const c = chat();
  const inside = c.conversation as any;
  const started: { compactAt?: number; resume?: string; afterCompact?: () => string | undefined }[] = [];
  let closed = 0;
  const session = { ...inside.session, used: true, closeAndWait: async () => void closed++ };
  inside.session = session;
  inside.agents = {
    claude: {
      ...claude,
      session: (o: object) => (
        started.push(o),
        Object.assign(new EventEmitter(), session, { start: async () => {}, contextUsage: async () => undefined, supportedModels: async () => [], supportedCommands: async () => [] })
      ),
    },
  };
  await c.say();
  assert.equal(started.length, 0, 'a regular chat has none');
  c.use({ ...A, compactAt: 150_000 });
  const said = await c.say();
  assert.match(said!, /Brief A/);
  await c.say();
  assert.deepEqual([started.map((o) => [o.compactAt, o.resume]), closed], [[[150_000, 'x']], 1], 'the same conversation, once');

  c.conversation.workflow = (name) => (name === 'look' ? { brief: 'Brief look', track: A.track!, compactAt: 200_000 } : undefined);
  const agent = (status: string) => inside.showTasks(inside.session, [{ id: 'a', kind: 'agent', title: 'x', agentType: 'Explore', status, startedAt: 1, steps: [] }]);
  agent('running');
  await c.conversation.sendText('/look find dogs');
  assert.equal(started.length, 1, 'not while an agent works');
  agent('completed');
  await c.say();
  assert.equal(started.at(-1)!.compactAt, 200_000, 'what was started here counts');
  const again = () => started.at(-1)!.afterCompact!();
  assert.match(again()!, /just summarized[\s\S]*Brief look/);
  c.use();
  await c.say();
  assert.deepEqual([started.at(-1)!.compactAt, again()], [undefined, undefined], 'a regular chat again');

  inside.agents.claude.can = copilot.can;
  c.use({ ...A, compactAt: 150_000 });
  const before = started.length;
  await c.say();
  assert.equal(started.length, before, 'others have no such limit');
});

/** A chat whose sessions are noted, with the workflow `look` (the usual limit, 150k) saved in a project of its own. */
function limitedChat(t: { after: (f: () => void) => void }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'team-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const places = { cwd: root, configDir: path.join(root, 'config') };
  saveWorkflow(places, {
    source: 'project',
    workflow: { ...emptyWorkflow(), name: 'look', description: 'Looks', steps: [{ id: 's', kind: 'agents', title: 'Search', instructions: '', members: [newMember('Explore')] }] },
  });
  const choice = new TeamChoice({ cwd: () => root, configDir: () => places.configDir, recall: () => 'auto', remember: () => {} });
  const c = chat();
  const inside = c.conversation as any;
  const started: { compactAt?: number; resume?: string; afterCompact?: () => string | undefined }[] = [];
  const session = { ...inside.session, used: true, closeAndWait: async () => {} };
  inside.session = session;
  inside.agents = {
    claude: {
      ...claude,
      session: (o: object) => (
        started.push(o),
        Object.assign(new EventEmitter(), session, { start: async () => {}, contextUsage: async () => undefined, supportedModels: async () => [], supportedCommands: async () => [] })
      ),
    },
  };
  const saved: Run[] = [];
  c.conversation.saveRun = (r) => saved.push(r);
  c.conversation.workflow = (name) => choice.command(name);
  c.conversation.findTeam = (name) => choice.find(name);
  const agent = (id: string, status: string) => inside.showTasks(inside.session, [{ id, kind: 'agent', title: 'x', agentType: 'Explore', status, startedAt: 1, steps: [] }]);
  return {
    ...c,
    inside,
    choice,
    started,
    saved,
    agent,
    /** The limit the session was last started with; none = the user's own Claude Code setting. */
    limit: () => (started.length ? started.at(-1)!.compactAt : undefined),
    finish(id: string) {
      agent(id, 'completed');
      inside.tracker.turnEnded(false);
      assert.equal(saved.at(-1)!.state, 'done');
    },
  };
}

test("a workflow's limit counts only for its work: the regular chat keeps the user's own", async (t) => {
  const c = limitedChat(t);

  // Its slash command, in the regular chat.
  await c.conversation.sendText('/look find dogs');
  assert.equal(c.limit(), 150_000, 'the workflow runs with its own limit');
  c.agent('a', 'running');
  c.finish('a');
  await c.say();
  assert.deepEqual([c.limit(), c.started.at(-1)!.resume], [undefined, 'x'], "then the same conversation goes on with the user's own limit");
  assert.equal(c.inside.tracker.workflow, undefined, 'and the next message is not more work of that workflow');
  await c.say();
  assert.equal(c.limit(), undefined, 'and keeps it');

  // With Auto chosen, as the menu gives it.
  c.use(c.choice.current);
  assert.equal(c.choice.current!.auto, true);
  const before = c.started.length;
  await c.say();
  assert.deepEqual([c.started.length, c.limit()], [before, undefined], 'Auto alone is still the regular chat');
  c.conversation.useOnce({ workflow: 'look', request: 'Find cats' });
  c.agent('b', 'running');
  c.agent('b', 'early');
  await c.say();
  assert.equal(c.limit(), 150_000, 'the workflow that was found has its limit');
  c.finish('b');
  await c.say();
  assert.equal(c.limit(), undefined, "and once it is done, the user's own counts again");

  // What Claude Code is given for each of them: only the workflow's sessions get a setting, and only on its command line,
  // which no settings file of the user's holds.
  assert.deepEqual(
    c.started.map((o) => compactOptions(o.compactAt)),
    [{ settings: { autoCompactWindow: 150_000 }, settingsDelivery: 'argv' }, {}, { settings: { autoCompactWindow: 150_000 }, settingsDelivery: 'argv' }, {}],
  );
});

test('a run that ended earlier and is saved late leaves the limit of the next workflow alone', async (t) => {
  const c = limitedChat(t);
  await c.conversation.sendText('/look find dogs');
  c.agent('a', 'running');
  c.finish('a');
  const old = c.saved.at(-1)!;
  await c.conversation.sendText('/look find cats');
  assert.equal(c.limit(), 150_000);
  // Such as the files that were found after it ended.
  c.inside.tracker.host.save({ ...old, files: [{ path: 'a.ts', made: true }] }, 'done');
  await c.say();
  assert.equal(c.limit(), 150_000, 'the new one keeps its limit');
  c.inside.tracker.host.save({ ...old, id: 'other', workflow: '/other', state: 'done' }, 'working');
  await c.say();
  assert.equal(c.limit(), 150_000, "and so it does when another workflow's run is done");
});

test('the work is done in the middle of a turn: its limit counts until the turn and its agents are done', async (t) => {
  const c = limitedChat(t);
  await c.conversation.sendText('/look find dogs');
  c.agent('a', 'running');
  c.inside.session.busy = true;
  c.inside.tracker.finishCard('Found them');
  assert.equal(c.saved.at(-1)!.state, 'done');
  assert.equal(c.inside.helpers.host.compactAt(), 150_000, 'for helpers it starts in that turn');
  assert.match(c.started.at(-1)!.afterCompact!()!, /just summarized/, 'and after a summary in that turn');
  c.inside.session.busy = false;
  await c.say();
  assert.equal(c.limit(), 150_000, 'not while an agent still works');
  c.agent('a', 'completed');
  await c.say();
  assert.equal(c.limit(), undefined, 'then the regular chat');
});

test('Auto offers what there is, and names ready-made workflows the user has not added', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'team-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  let leads = claude.leads;
  const ready = [
    { id: 'look', description: 'Mine already', steps: [] },
    { id: 'fix-bug', description: 'Fixes a bug', steps: ['Find', 'Fix'] },
  ];
  const choice = new TeamChoice({ cwd: () => root, configDir: () => path.join(root, 'config'), recall: () => 'auto', remember: () => {}, leads: () => leads, ready: () => ready });
  assert.deepEqual([choice.state.active, choice.current], [undefined, undefined]);
  saveWorkflow(
    { cwd: root, configDir: path.join(root, 'config') },
    {
      source: 'project',
      workflow: { ...emptyWorkflow(), name: 'look', description: 'Looks\naround', steps: [{ id: 's', kind: 'agents', title: 'Search', instructions: '', members: [newMember('Explore')] }] },
    },
  );
  const { brief, auto, track, compactAt } = choice.current!;
  assert.deepEqual([choice.state.active, auto, track, compactAt, choice.command('look')!.compactAt], ['auto', true, undefined, undefined, 150_000], "Auto itself keeps the user's own limit");
  assert.match(brief, /- `look`: Looks around \(Search\)[\s\S]*not added[\s\S]*- `fix-bug`: Fixes a bug \(Find → Fix\)/);
  assert.doesNotMatch(brief, /Mine already|antiphon-start/);
  assert.match(choice.find('/Look')!.brief, /You are the team lead/);
  leads = copilot.leads;
  assert.match(choice.current!.brief, /ask_user[\s\S]*```antiphon-start\n\{"workflow":"look"/);
  assert.doesNotMatch(choice.current!.brief, /mcp__/);
});

test('a chat used from a chat app suggests a workflow that fits, and never offers to make one', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'team-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  let chosen: string | undefined;
  let leads = claude.leads;
  const choice = new TeamChoice({
    cwd: () => root,
    configDir: () => path.join(root, 'config'),
    recall: () => chosen,
    remember: () => {},
    leads: () => leads,
    ready: () => [{ id: 'fix-bug', description: 'Fixes a bug', steps: [] }],
  });
  choice.suggest(true);
  assert.equal(choice.current, undefined, 'without a workflow it stays a plain chat');
  const { file } = saveWorkflow(
    { cwd: root, configDir: path.join(root, 'config') },
    {
      source: 'project',
      workflow: { ...emptyWorkflow(), name: 'look', description: 'Looks around', steps: [{ id: 's', kind: 'agents', title: 'Search', instructions: '', members: [newMember('Explore')] }] },
    },
  );
  const { brief, auto } = choice.current!;
  assert.deepEqual([auto, choice.state.active], [true, undefined], 'the menu still says that it is a regular chat');
  assert.match(brief, /from a chat app[\s\S]*`look`: Looks around[\s\S]*Do not offer to make one/);
  assert.doesNotMatch(brief, /fix-bug|turned on Auto/);
  leads = copilot.leads;
  assert.match(choice.current!.brief, /```antiphon-start/, 'any agent can do it');
  chosen = file;
  assert.match(choice.current!.brief, /You are the team lead/, 'a choice in the menu counts more');
  chosen = undefined;
  choice.suggest(false);
  assert.equal(choice.current, undefined, 'the user is back at VS Code: a plain chat again');
});

test('team notes are left out when earlier messages are shown', () => {
  assert.equal(stripEditorNotes(`${teamNote('x </agent_team> y')}\nhello`), 'hello');
  assert.equal(stripEditorNotes(`${TEAM_OFF}\nhello`), 'hello');
});

test('the team of the OpenSpec plugin can be chosen while the plugin is installed', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'team-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const plugin = path.join(root, 'plugin');
  fs.mkdirSync(path.join(plugin, 'skills/opsx-team'), { recursive: true });
  fs.writeFileSync(path.join(plugin, 'skills/opsx-team/SKILL.md'), 'Run it');
  installPlugin(root, 'openspec-agent-teams', plugin);
  let chosen: string | undefined;
  const choice = new TeamChoice({ cwd: () => root, configDir: () => root, recall: () => chosen, remember: (f) => (chosen = f) });
  const [item] = choice.state.items;
  assert.equal(item.name, 'OpenSpec team');
  assert.ok(!('brief' in item));
  assert.equal(choice.current, undefined);
  choice.choose(item.file);
  assert.equal(choice.state.active, item.file);
  assert.ok(choice.current!.brief.includes(path.join(plugin, 'skills/opsx-team/SKILL.md')));
  fs.rmSync(path.join(root, 'settings.json'));
  assert.deepEqual([choice.state.items, choice.state.active, choice.current], [[], undefined, undefined]);
});

test('Copilot leads with its own tools, and is told where agents are that it may not know', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'team-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const configDir = path.join(root, 'config');
  fs.mkdirSync(path.join(configDir, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'agents/qa.md'), '---\nname: qa\ndescription: Tests\n---\nTest it.\n');
  fs.mkdirSync(path.join(root, 'plugin/skills/opsx-team'), { recursive: true });
  fs.writeFileSync(path.join(root, 'plugin/skills/opsx-team/SKILL.md'), 'Run it');
  installPlugin(configDir, 'openspec-agent-teams', path.join(root, 'plugin'));
  const step = (id: string, ...members: Member[]) => ({ id, kind: 'agents' as const, title: id, instructions: '', members });
  const { file } = saveWorkflow(
    { cwd: root, configDir },
    {
      source: 'user',
      workflow: { ...emptyWorkflow(), name: 'look', steps: [step('Search', newMember('Explore'), newMember('Plan')), step('Test', { ...newMember('qa', 'Test all'), model: 'opus' })] },
    },
  );
  let leads = copilot.leads;
  const choice = new TeamChoice({ cwd: () => root, configDir: () => configDir, recall: () => file, remember: () => {}, leads: () => leads });
  const { brief } = choice.current!;
  assert.match(brief, /`explore`\n- `general-purpose`: Only study and plan/);
  assert.match(brief, /- `qa`: Test all/);
  assert.ok(brief.includes(`qa: ${path.join(configDir, 'agents/qa.md')}`));
  assert.doesNotMatch(brief, /AskUserQuestion|subagent_type|Agent tool|mcp__|opus/);
  assert.deepEqual(
    choice.state.items.map((i) => i.name),
    ['look'],
    'the plugin is for Claude',
  );
  leads = claude.leads;
  assert.match(choice.current!.brief, /`qa` \(model: `opus`\)/);
  const qa = path.join(configDir, 'agents/qa.md');
  fs.writeFileSync(qa, fs.readFileSync(qa, 'utf8').replace('---\n', '---\nruns-with: copilot\n'));
  assert.match(choice.current!.brief, /`qa` \(model: `opus`\)/, 'the workflow asks for a Claude model');
  assert.equal(choice.state.items.length, 2);
});

test('with Copilot, the slash command of a workflow is sent as its instructions', async () => {
  const { conversation, sent } = fakeConversation();
  const inside = conversation as any;
  const { session } = inside;
  conversation.workflow = (name) => (name === 'look' ? { brief: 'The brief', track } : undefined);
  await conversation.sendText('/look find dogs');
  assert.deepEqual([sent[0].text, sent[0].context], ['/look find dogs', undefined]);
  conversation.useAgent('copilot');
  inside.session = session;
  await conversation.sendText('/look find dogs');
  assert.equal(sent[1].text, 'find dogs');
  assert.match(sent[1].context!, /^<antiphon_tools>[^]*<\/antiphon_tools>\n<agent_team>For this request, .*\n\nThe brief<\/agent_team>$/);
  await conversation.sendText('/other x');
  assert.deepEqual([sent[2].text, sent[2].context], ['/other x', undefined]);
});
