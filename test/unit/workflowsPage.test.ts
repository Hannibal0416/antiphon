import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { AgentInfo, SkillInfo } from '@antiphon/shared/library/api';
import type { Api, Handlers } from '@antiphon/shared/hub/messages';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { Draft, SavedWorkflow, TeamSettings } from '@antiphon/shared/workflows/api';
import { TEMPLATES } from '../helpers/templates';
import { readTeam } from '@antiphon/core/workflows/team';
import { openHub } from '../helpers/hub';

const agent = (name: string, source: AgentInfo['source'] = 'project'): AgentInfo => ({
  file: `/p/${name}.md`,
  name,
  ref: name,
  description: `About ${name}`,
  source,
  editable: true,
  model: '',
  effort: '',
  skills: [],
  extra: '',
  color: '',
  prompt: '',
});
const skill = (name: string, plugin?: string): SkillInfo => ({
  name,
  description: `How to ${name}`,
  settings: '',
  file: `/p/${name}/SKILL.md`,
  source: plugin ? 'plugin' : 'project',
  plugin,
  editable: !plugin,
});
const savedOne = (name: string, change: Partial<SavedWorkflow> = {}): SavedWorkflow => ({
  ...structuredClone(TEMPLATES[1].workflow),
  name,
  file: `/p/.claude/commands/${name}.md`,
  source: 'project',
  editedByHand: false,
  ...change,
});

/** The page with files that are kept in memory. */
async function open(t: TestContext, files: SavedWorkflow[] = [], more: Partial<Handlers<Api>> = {}, drafts: Draft[] = []) {
  const asked: string[] = [];
  const state = { files, confirm: true, asked };
  const p = await openHub('workflows', {
    'accounts.signedIn': () => [],
    'agents.list': () => ({ agents: [agent('dev'), agent('reviewer', 'user')], projectDir: '', userDir: '' }),
    'skills.list': () => ({ skills: [skill('tdd'), skill('style', 'crew')], sources: ['project'] }),
    'mcp.list': () => [{ name: 'playwright', command: 'npx it', keys: [], about: 'Opens pages', builtIn: true, allowed: true }],
    'workflows.list': () => ({ workflows: state.files, projectDir: '', userDir: '', drafts }),
    'workflows.keepDrafts': () => {},
    'workflows.teamSettings': () => [],
    'workflows.asking': () => ({ connected: {}, places: {} }),
    'workflows.ready': () => [],
    // Most of these tests are about the cards.
    'preferences.read': () => ({ look: 'map', workflowEditor: 'cards' }) as any,
    'workflows.teamTrack': () => true,
    'runs.list': () => [],
    'runs.places': () => ({ copy: true, last: 'copy' }),
    'runs.start': () => {},
    'workflows.save': ({ file, source, workflow }) => {
      const now = savedOne(workflow.name, { ...workflow, source });
      state.files = [...state.files.filter((f) => f.file !== file), now];
      return now;
    },
    'workflows.delete': ({ file }) => {
      state.files = state.files.filter((f) => f.file !== file);
      return true;
    },
    'hub.confirm': ({ message }) => {
      asked.push(message);
      return state.confirm;
    },
    'hub.send': () => {},
    ...more,
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(10);
  // The first workflow, as most tests are about changing one.
  if (files.length + drafts.length) p.$('.main .template').click();
  if (files.length) p.button('Edit').click();
  const fire = (el: any, type: string) => {
    const e = new p.window.Event(type, { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  };
  /** False if the place didn't take it. */
  const drag = async (from: any, to: any) => {
    fire(from, 'dragstart');
    await p.settle(5);
    const taken = fire(to, 'dragover');
    if (taken) fire(to, 'drop');
    else fire(from, 'dragend');
    assert.equal(p.all('.canDrop, .dropHere').length, 0);
    return taken;
  };
  const fromPalette = (name: string) => p.all('.paletteItem').find((x) => x.querySelector('strong').textContent === name);
  const steps = () => p.all('.step').map((s) => [...s.querySelectorAll('.memberOpen strong')].map((m: any) => m.textContent).join('+') || (s.matches('.approval') ? '?' : '-'));
  return { ...p, state, drag, fromPalette, steps };
}

test('builds a workflow by dragging, and saves it', async (t) => {
  const p = await open(t);
  p.button('Start with an empty one').click();
  p.fill('[data-key=name]', 'my-flow');
  await p.drag(p.fromPalette('dev'), p.$('.gap'));
  await p.drag(p.fromPalette('reviewer'), p.all('.gap')[1]);
  await p.drag(p.fromPalette('Approval step'), p.all('.gap')[1]);
  assert.deepEqual(p.steps(), ['dev', '?', 'reviewer']);
  await p.drag(p.fromPalette('Explore'), p.$('.step'));
  assert.deepEqual(p.steps(), ['dev+Explore', '?', 'reviewer']);
  assert.equal(await p.drag(p.fromPalette('Plan'), p.all('.step')[1]), false, 'an approval takes no agent');
  await p.drag(p.all('.member')[1], p.all('.step')[2]);
  assert.deepEqual(p.steps(), ['dev', '?', 'reviewer+Explore']);
  await p.drag(p.all('.member')[2], p.all('.gap')[3]);
  assert.deepEqual(p.steps(), ['dev', '?', 'reviewer', 'Explore']);
  assert.equal(await p.drag(p.all('.handle')[3], p.all('.gap')[4]), false, 'its own place');
  await p.drag(p.all('.handle')[3], p.all('.gap')[0]);
  assert.deepEqual(p.steps(), ['Explore', 'dev', '?', 'reviewer']);
  await p.drag(p.fromPalette('Plan'), p.$('.member'));
  assert.deepEqual(p.steps(), ['Plan', 'dev', '?', 'reviewer']);
  await p.drag(p.fromPalette('reviewer'), p.$('.lead'));
  assert.equal(p.$('[data-key="lead.agent"]').value, 'reviewer');

  p.button('Save').click();
  await p.settle(10);
  const { args } = p.calls.find((c) => c.name === 'workflows.save')!;
  assert.equal(args[0].workflow.name, 'my-flow');
  assert.equal(args[0].workflow.lead.agent, 'reviewer');
  assert.equal(args[0].workflow.steps.length, 4);
  assert.equal(p.text('.main h2'), '/my-flow', 'back to looking at it');
});

test('everything works without a mouse too', async (t) => {
  const p = await open(t, [savedOne('one')]);
  const pick = (selector: string, value: string) => {
    p.$(selector).value = value;
    p.$(selector).dispatchEvent(new p.window.Event('change', { bubbles: true }));
  };
  pick('[data-key="build.add"]', 'dev');
  assert.deepEqual(p.steps(), ['general-purpose+dev', 'general-purpose']);
  p.all('.memberOpen')[1].click();
  pick('[data-key="build.1.model"]', 'opus');
  pick('[data-key="build.1.effort"]', 'high');
  p.fill('[data-key="build.1.task"]', 'The pages');
  assert.match(p.all('.memberOpen')[1].textContent, /Opus · High effort/);
  pick('[data-key="build.1.move"]', '+');
  assert.deepEqual(p.steps(), ['general-purpose', 'dev', 'general-purpose']);
  p.button('+ Approval step').click();
  p.all('.step')[3].querySelector('[title="Move up"]').click();
  p.all('.step')[0].querySelector('[title="Remove step"]').click();
  assert.deepEqual(p.steps(), ['dev', '?', 'general-purpose']);
  p.button('Save').click();
  await p.settle(10);
  const w = p.calls.find((c) => c.name === 'workflows.save')!.args[0].workflow;
  assert.deepEqual(w.steps[0].members, [{ agent: 'dev', model: 'opus', effort: 'high', task: 'The pages' }]);
  assert.equal(w.steps[2].repeat, undefined, 'the step it went back to is gone');
});

test('work can only be given to agents that are signed in', async (t) => {
  let ids: AgentId[] = [];
  const one = savedOne('one');
  one.steps[1].members[0].by = 'codex';
  const p = await open(t, [one], { 'accounts.signedIn': () => ids });
  const names = (at: number) => {
    p.all('.memberOpen')[at].click();
    const found = [...(p.$('.memberSettings [data-key$=".by"]')?.options ?? [])].map((o: any) => o.textContent);
    p.button('Done').click();
    return found;
  };
  assert.deepEqual(names(0), [], 'nothing to choose');
  assert.deepEqual(names(1).slice(1), ['Codex (not signed in)'], 'what was chosen stays');
  ids = ['claude', 'antigravity'];
  p.post({ type: 'changed', topic: 'signedIn' });
  await p.settle(10);
  assert.deepEqual(names(0).slice(1), ['Claude', 'Antigravity']);
});

test('a step can choose another agent and its model, or keep what the file says', async (t) => {
  const reviewer = { ...agent('dev'), by: { agent: 'copilot' as const, model: 'luna', effort: '' as const } };
  const one = savedOne('one');
  for (const s of one.steps) s.members = s.members.map((m) => ({ ...m, agent: 'dev', model: '', effort: '' }));
  const p = await open(t, [one], {
    'agents.list': () => ({ agents: [reviewer], projectDir: '', userDir: '' }),
    'accounts.signedIn': () => ['claude', 'copilot'],
    'accounts.models': () => [
      { value: '', label: 'Default', description: '', efforts: [] },
      { value: 'terra', label: 'Terra', description: '', efforts: [] },
    ],
  });
  const at = (key: string) => p.$(`.memberSettings [data-key$=".${key}"]`);
  const pick = async (key: string, value: string) => {
    at(key).value = value;
    at(key).dispatchEvent(new p.window.Event('change', { bubbles: true }));
    await p.settle(10);
  };
  const card = () => p.all('.memberOpen')[0].textContent;
  assert.match(card(), /With Copilot · luna/);
  p.all('.memberOpen')[0].click();
  assert.equal(at('by').options[0].textContent, 'As in its file (Copilot)');
  await pick('model', 'opus');
  assert.match(card(), /Opus/);
  assert.match(p.text('.memberSettings'), /Claude does it/);
  await pick('by', 'copilot');
  assert.deepEqual(
    [...at('model').options].map((o: any) => o.textContent),
    ['As in its file (luna)', 'Terra'],
  );
  await pick('model', 'terra');
  assert.match(card(), /With Copilot · terra/);
  p.button('Save').click();
  await p.settle(10);
  const { members } = p.calls.find((c) => c.name === 'workflows.save')!.args[0].workflow.steps.find((s: any) => s.members.length);
  assert.deepEqual([members[0].by, members[0].model], ['copilot', 'terra']);
});

test('says what is missing instead of saving, and names lost agents', async (t) => {
  const lost = savedOne('lost');
  lost.steps[0].members[0].agent = 'gone';
  const p = await open(t, [lost]);
  assert.match(p.text('.note'), /Not found: gone/);
  p.button('New workflow').click();
  p.button('Start with an empty one').click();
  p.button('Save').click();
  assert.match(p.text('.note.error'), /Give the workflow a name.*at least one agent/);
  p.fill('[data-key=name]', 'x');
  assert.doesNotMatch(p.text('.note.error'), /name/);
  assert.equal(
    p.calls.some((c) => c.name === 'workflows.save'),
    false,
  );
});

test('changes that are not saved stay, also when the files or the page change', async (t) => {
  const p = await open(t, [savedOne('one'), savedOne('two')], {}, [{ source: 'user', workflow: { ...TEMPLATES[1].workflow, name: 'kept' } }]);
  p.all('.entry')
    .find((e) => e.textContent.startsWith('/kept'))
    .click();
  assert.equal(p.$('[data-key=name]').value, 'kept', 'from before the page was closed');
  const entry = (name: string) => p.all('.entry').find((e) => e.textContent.startsWith(`/${name}`));
  entry('one').click();
  p.button('Edit').click();
  p.fill('[data-key=description]', 'half a sen');
  assert.match(entry('one').textContent, /Not saved/);
  entry('two').click();
  p.post({ type: 'changed', topic: 'workflows' });
  await p.settle(10);
  entry('one').click();
  assert.equal(p.$('[data-key=description]').value, 'half a sen');
  await p.settle(450);
  const drafts = p.calls.filter((c) => c.name === 'workflows.keepDrafts').at(-1)!.args[0].drafts;
  assert.deepEqual(
    drafts.map((d: Draft) => d.workflow.name),
    ['kept', 'one'],
  );

  p.state.confirm = false;
  p.button('Cancel').click();
  await p.settle(10);
  assert.equal(p.$('[data-key=description]').value, 'half a sen');
  p.state.confirm = true;
  p.button('Cancel').click();
  await p.settle(10);
  assert.equal(p.$('[data-key=description]'), null);
  assert.equal(p.text('.viewAbout'), TEMPLATES[1].workflow.description);
});

test('asks before replacing what was changed elsewhere', async (t) => {
  const p = await open(t, [savedOne('one')]);
  p.fill('[data-key=description]', 'mine');
  p.state.files = [savedOne('one', { editedByHand: true })];
  p.state.confirm = false;
  p.button('Save').click();
  await p.settle(10);
  assert.deepEqual(p.state.asked, ['Replace the file of /one?']);
  assert.equal(
    p.calls.some((c) => c.name === 'workflows.save'),
    false,
  );
  p.state.files = [savedOne('one', { description: 'theirs' })];
  p.button('Save').click();
  await p.settle(10);
  assert.equal(p.state.asked.length, 2);
  assert.equal(p.$('[data-key=description]').value, 'mine');
});

test('Run saves first and sends the command; Delete asks', async (t) => {
  const p = await open(t, [savedOne('one')]);
  p.fill('[data-key=description]', 'new');
  p.button('Run…').click();
  await p.settle(10);
  p.$('dialog textarea').value = 'add a login\npage';
  p.button('Start').click();
  await p.settle(20);
  const names = p.calls.map((c) => c.name);
  assert.ok(names.indexOf('workflows.save') > 0 && names.indexOf('workflows.save') < names.indexOf('runs.start'));
  assert.deepEqual(p.calls.find((c) => c.name === 'runs.start')!.args, [{ workflow: 'one', request: 'add a login\npage', where: 'copy' }]);
  assert.equal(p.text('#heading h1'), 'Runs', 'one in the background is seen there');
  p.all('.side button, .list button')
    .find((x) => x.textContent.includes('one'))
    .click();
  p.state.confirm = false;
  p.button('Delete').click();
  await p.settle(10);
  assert.equal(p.state.files.length, 1);
  p.state.confirm = true;
  p.button('Delete').click();
  await p.settle(10);
  assert.equal(p.state.files.length, 0);
  assert.ok(p.$('.ways'));
});

test('shows the plugin team, and where each value comes from', async (t) => {
  const team = (scope: TeamSettings['scope'], qa: string): TeamSettings => ({
    plugin: 'openspec-agent-teams',
    scope,
    file: `/${scope}.json`,
    files: [
      { scope: 'user', file: '/user.json' },
      { scope: 'project', file: '/project.json' },
    ],
    values: {},
    own: ['models.qa'],
    settings: { 'models.qa': { value: qa, from: scope }, max_parallel: { value: 7, from: 'user' } },
  });
  const p = await open(t, [], {
    'workflows.teamSettings': ({ scope }) => [team(scope, 'opus')],
    'workflows.setTeamSetting': ({ scope, value }) => {
      if (value === 'fable') throw new Error('no');
      return team(scope, String(value));
    },
    'workflows.setTeamTrack': () => {},
    'hub.openFile': () => {},
  });
  p.all('.entry').at(-1).click();
  assert.match(p.text('.main'), /Settings for you, in all projects: \/user\.json.*Settings for this project: \/project\.json.*lowest one/s);
  p.$('[data-key="settings.project"]').click();
  assert.deepEqual(p.calls.at(-1)!.args, [{ path: '/project.json' }]);
  p.button('Edit').click();
  assert.match(p.text('.main'), /steps belong to the plugin/);
  p.button('This project').click();
  await p.settle(10);
  const about = (key: string) => p.$(`[data-key="${key}"]`).closest('.setting').querySelector('.about').textContent;
  assert.match(about('models.qa'), /set here.*Reset/);
  assert.equal(about('max_parallel'), 'from your settings');
  p.$('[data-key="track"]').click();
  await p.settle(10);
  assert.deepEqual(p.calls.at(-1)!.args, [{ track: false }]);
  assert.equal(p.$('[data-key="track"]').checked, false);
  p.fill('[data-key="models.qa"]', 'haiku');
  await p.settle(10);
  assert.deepEqual(p.calls.at(-1)!.args, [{ plugin: 'openspec-agent-teams', scope: 'project', key: 'models.qa', value: 'haiku' }]);
  p.fill('[data-key="models.qa"]', 'fable');
  await p.settle(10);
  assert.match(p.text('#problem'), /Could not save the setting: no/);
  assert.equal(p.$('[data-key="models.qa"]').value, 'haiku');
});

test('opens with every workflow by itself, also that of a plugin', async (t) => {
  const p = await open(t, [savedOne('one', { description: 'First' }), savedOne('two', { source: 'user' })], {
    'workflows.teamSettings': () => [readTeam({ home: '/none', cwd: '/none' }, 'user')],
  });
  assert.deepEqual(
    p.all('.side button strong').map((x) => x.textContent),
    ['/one', '/two', 'OpenSpec team'],
    'only what the user has',
  );
  p.button('All workflows').click();
  const cards = () => p.all('.main .template').map((c) => [c.querySelector('strong').textContent, c.querySelector('.from').textContent]);
  assert.deepEqual(cards(), [
    ['/one', 'This project'],
    ['/two', 'Personal'],
    ['OpenSpec team', 'Plugin openspec-agent-teams'],
  ]);
  assert.equal(p.all('.side h3').length, 0);
  p.all('.main .template')[2].click();
  assert.equal(p.text('.main h2'), 'OpenSpec team');
});

test('a workflow is shown first, and changed only after Edit; that of a plugin looks the same', async (t) => {
  const one = savedOne('one', { description: 'First' });
  one.steps[0].members[0] = { agent: 'team:dev', model: 'opus', effort: 'high', task: 'Build it' };
  const p = await open(t, [one], { 'workflows.teamSettings': () => [readTeam({ home: '/none', cwd: '/none' }, 'user')] });
  p.button('Cancel').click();
  await p.settle(10);
  const look = () => ({
    parts: p
      .all('.main > *')
      .map((e) => e.className.split(' ')[0] || e.tagName)
      .slice(0, 3),
    flow: p.all('.stepsFlat .node').map((n) => `${n.getAttribute('role')} ${n.getAttribute('aria-label')}`),
    fields: p.all('.main input:not([data-key=track]), .main select, .main textarea').length,
  });
  const mine = look();
  assert.deepEqual(mine.flow, ['img Team lead, Talks to you', 'img 1. Build, 1 agent', 'img dev, Opus', 'img 2. Review, Or back to 1', "img general-purpose, Lead's model"]);
  assert.equal(mine.fields, 0);
  assert.equal(p.$('.page-workflows').classList.contains('building'), false);
  const rows = p.all('.roles .role').map((r) => r.textContent);
  assert.match(rows[2], /^devBuild itStep 1: BuildOpusHigh$/);
  assert.match(rows[3], /Step 2: Review\. Back to Step 1: Build if there are problems, at most 3 timesSame as conversationDefault$/);

  p.all('.entry').at(-1).click();
  const theirs = look();
  assert.deepEqual([theirs.parts, theirs.fields, theirs.flow.length], [mine.parts, 0, 14]);
  assert.match(p.text('.roles'), /VWrites the specSonnetHigh/);
  p.button('Edit').click();
  assert.ok(look().fields > 10);
  p.button('Done').click();
  assert.equal(look().fields, 0);

  // Its steps can be changed in a copy.
  p.button('Make my own copy').click();
  assert.equal(p.$('[data-key=name]').value, 'openspec-team');
  assert.equal(p.steps().length, 8);
  p.button('+ Approval step').click();
  p.button('Save').click();
  await p.settle(10);
  const saved = p.calls.find((c) => c.name === 'workflows.save')!.args[0].workflow;
  assert.equal(saved.steps.length, 9);
  assert.deepEqual(saved.steps[0].members[0], {
    agent: 'openspec-agent-teams:openspec-spec-writer',
    model: 'sonnet',
    effort: 'high',
    task: 'Create the change and its artifacts from what the user asked for.',
  });
});

test('the steps have the chosen look, and an agent in them opens its page', async (t) => {
  let look = '3d';
  const one = savedOne('one');
  one.steps[0].members[0] = { agent: 'dev', model: '', effort: '', task: 'Build it' };
  const p = await open(t, [one], { 'preferences.read': () => ({ look }) as any });
  p.button('Cancel').click();
  await p.settle(10);
  assert.match(p.text('.stepsPicture'), /Loading the 3D map/);
  assert.equal(p.$('.stepsFlat'), null);
  look = 'map';
  p.post({ type: 'changed', topic: 'preferences' });
  await p.settle(10);
  assert.equal(p.$('.look3dNote'), null);
  const dev = p.$('.stepsFlat .agent[role=button]');
  assert.match(dev.getAttribute('aria-label'), /^dev, /);
  dev.dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }));
  await p.settle(10);
  assert.equal(p.$('.page-agents').hidden, false);
  assert.equal(p.$('.stepsFlat'), null, 'nothing goes on behind another page');
  p.$('[data-tab=workflows]').click();
  assert.ok(p.$('.stepsFlat'));
});

test('tracking on the board is on for a new workflow, and can be switched with Edit', async (t) => {
  const p = await open(t, [savedOne('one', { track: false })]);
  assert.equal(p.$('[data-key="track"]').checked, false);
  p.button('Cancel').click();
  p.$('[data-key="track"]').click(); // saved at once, also without Edit
  await p.settle(10);
  assert.equal(p.calls.find((c) => c.name === 'workflows.save')!.args[0].workflow.track, true);
  assert.equal(p.$('.page-workflows').classList.contains('building'), false);
  assert.equal(p.$('[data-key="track"]').checked, true);
  p.button('New workflow').click();
  p.button('Start with an empty one').click();
  assert.equal(p.$('[data-key="track"]').checked, true);
});

test('the conversation of the lead has a limit, which can be changed with Edit', async (t) => {
  const p = await open(t, [savedOne('one'), savedOne('two', { compactAt: 180_000 })]);
  const box = () => p.$('[data-key=compactAt]');
  const last = () => p.calls.filter((c) => c.name === 'workflows.save').at(-1)!.args[0].workflow;
  const choose = async (value: string) => {
    box().value = value;
    box().dispatchEvent(new p.window.Event('change', { bubbles: true }));
    p.button('Save').click();
    await p.settle(10);
  };
  assert.equal(box().value, '150000');
  await choose('0');
  assert.equal(last().compactAt, 0);
  assert.match(p.$('.main').textContent, /Claude decides when the conversation is summarized/);
  p.button('Edit').click();
  await choose('150000');
  assert.equal('compactAt' in last(), false, 'the usual one is not written down');
  assert.match(p.$('.main').textContent, /summarized at 150,000 tokens/);
});

test('describing a new workflow starts a chat with Claude', async (t) => {
  const p = await open(t, [], { 'workflows.chat': () => {} });
  p.button('New workflow').click();
  p.button('Describe it in the chat').click();
  p.fill('[data-key=idea]', 'Research and check');
  p.button('Chat about it').click();
  await p.settle(10);
  assert.deepEqual(p.calls.find((c) => c.name === 'workflows.chat')!.args, [{ idea: 'Research and check', source: 'project' }]);
  assert.match(p.text('.chatBox'), /goes on in the chat/);
});

test('the wizard builds a team step by step, with a new agent, and saves it', async (t) => {
  const agents = [agent('dev')];
  const p = await open(t, [], {
    'agents.list': () => ({ agents, projectDir: '', userDir: '' }),
    'agents.save': ({ settings }) => (agents.push(agent(settings.name)), agents.at(-1)!),
  });
  p.button('Answer a few questions').click();
  const next = () => p.$('[data-key="wizard.next"]').click();
  next();
  assert.match(p.text('.wizard .note'), /what the team should do/);
  p.fill('[data-key="wizard.goal"]', 'Check the links in my docs');
  next();
  assert.equal(p.$('[data-key="wizard.on.work"]').disabled, true);
  p.$('[data-key="wizard.on.plan"]').click();
  p.$('[data-key="wizard.on.test"]').click();
  next();
  assert.deepEqual(
    p.all('.wizardStep h3').map((h) => h.textContent),
    ['Build', 'Review', 'Test'],
  );
  p.fill('[data-key="wizard.work.0.agent"]', 'dev');
  p.fill('[data-key="wizard.work.0.model"]', 'opus');
  p.$('[data-key="wizard.review.add"]').click();
  p.fill('[data-key="wizard.review.1.agent"]', ' new');
  p.fill('[data-key="newAgent.name"]', 'Bad Name');
  p.button('Create').click();
  assert.match(p.text('.newAgent .note'), /lower case/);
  p.fill('[data-key="newAgent.name"]', 'link-checker');
  p.fill('[data-key="newAgent.about"]', 'Checks links');
  p.fill('[data-key="newAgent.prompt"]', 'Open every link.');
  p.button('Create').click();
  await p.settle(20);
  assert.equal(p.$('[data-key="wizard.review.1.agent"]').value, 'link-checker');
  p.$('[data-key="wizard.back"]').click();
  assert.equal(p.$('[data-key="wizard.on.plan"]').checked, false, 'what was answered stays');
  next();
  next();
  assert.match(p.text('.wizardBody'), /called \/check-links-docs/);
  assert.match(p.text('.wizardSummary'), /You approve the plan.*Builddev \(Opus\)Reviewgeneral-purpose \+ link-checker · goes back to “Build”/);
  next();
  await p.settle(20);
  const [saved] = p.state.files;
  assert.deepEqual([saved.name, saved.description, saved.track, saved.source], ['check-links-docs', 'Check the links in my docs', true, 'project']);
  assert.deepEqual(
    saved.steps.map((s) => [s.kind, s.members.map((m) => m.agent).join('+'), s.repeat?.step]),
    [
      ['approval', '', undefined],
      ['agents', 'dev', undefined],
      ['agents', 'general-purpose+link-checker', 'work'],
      ['agents', 'general-purpose', 'work'],
    ],
  );
  assert.match(p.text('.main'), /check-links-docs/, 'it is shown');
  assert.equal(p.$('.wizard'), null);
});

/** The steps as they are inside of the conditions and loops: "dev [each: reviewer] [if: dev | ?]". */
function arranged(list: any): string {
  return [...list.children]
    .flatMap((el: any) => {
      if (el.matches('.step')) return el.matches('.approval') ? '?' : (el.querySelector('.memberOpen strong')?.textContent ?? '-');
      if (!el.matches('.block')) return [];
      const kind = ['if', 'until', 'each'].find((k) => el.classList.contains(k));
      return `[${kind}: ${[...el.children]
        .filter((x: any) => x.matches('.blockPart'))
        .map(arranged)
        .join(' | ')}]`;
    })
    .join(' ');
}

test('cards: steps go in and out of conditions and loops by dragging', async (t) => {
  const p = await open(t);
  p.button('Start with an empty one').click();
  p.fill('[data-key=name]', 'my-flow');
  const now = () => arranged(p.$('.flow'));
  const gapIn = (part: number, at = 0) => [...p.all('.blockPart')[part].children].filter((x: any) => x.matches('.gap'))[at];
  await p.drag(p.fromPalette('dev'), p.$('.gap'));
  await p.drag(p.fromPalette('If / else'), p.all('.gap')[1]);
  assert.equal(now(), 'dev [if:  | ]');
  assert.match(p.text('.blockPart'), /Then.*No steps yet/);
  await p.drag(p.fromPalette('reviewer'), gapIn(0));
  await p.drag(p.fromPalette('Approval step'), gapIn(1));
  await p.drag(p.fromPalette('Plan'), gapIn(0, 1));
  assert.equal(now(), 'dev [if: reviewer Plan | ?]');
  assert.deepEqual(
    p.all('.stepNumber').map((n) => n.textContent),
    ['1', '2', '3', '4'],
  );
  // A loop into the branch, and a step into the loop.
  await p.drag(p.fromPalette('Repeat until'), gapIn(0, 1));
  await p.drag(p.all('.step .handle')[2], p.$('.block.until .gap'));
  assert.equal(now(), 'dev [if: reviewer [until: Plan] | ?]');
  const handleOf = (kind: string) => p.$(`.block.${kind} > .cardHead .handle`);
  assert.equal(await p.drag(handleOf('if'), p.$('.block.until .gap')), false, 'not into itself');
  assert.equal(await p.drag(handleOf('until'), gapIn(0, 1)), false, 'its own place');
  await p.drag(handleOf('until'), p.$('.gap'));
  assert.equal(now(), '[until: Plan] dev [if: reviewer | ?]', 'with what is in it');

  p.button('Save').click();
  assert.match(p.text('.note.error'), /“Repeat until” has no condition[^]*“If” has no condition/);
  p.fill('.block.until input', 'it works');
  p.fill('.block.if input', 'it rains');
  p.button('Save').click();
  await p.settle(10);
  const w = p.calls.find((c) => c.name === 'workflows.save')!.args[0].workflow;
  assert.deepEqual(
    w.flow.map((n: any) => [n.kind, n.condition, n.do?.length, n.else?.length]),
    [
      ['until', 'it works', 1, undefined],
      [undefined, undefined, undefined, undefined],
      ['if', 'it rains', 1, 1],
    ],
  );
  assert.match(p.text('.roles.view'), /Step 4: Your approval. Otherwise, if not “it rains”/, 'it says so where it is only shown');
});

test('cards: a loop over the list of a step, without a mouse', async (t) => {
  const p = await open(t, [savedOne('one')]);
  const pick = (selector: string, value: string) => {
    p.$(selector).value = value;
    p.$(selector).dispatchEvent(new p.window.Event('change', { bubbles: true }));
  };
  const now = () => arranged(p.$('.flow'));
  assert.equal(p.all('[data-key$=".makes"]').length, 0, 'nothing about lists without a loop');
  p.button('+ For each').click();
  p.$('[data-key="b1.do.+ Step"]').click();
  assert.equal(now(), 'general-purpose general-purpose [each: -]');
  pick('.block .addMember', 'dev');

  // Move up goes through every place, into the loop and out of it.
  const up = (title: string) => p.$(`[data-step="review"] [title="${title}"]`).click();
  up('Move down');
  assert.equal(now(), 'general-purpose [each: general-purpose dev]');
  up('Move down');
  up('Move down');
  assert.equal(now(), 'general-purpose [each: dev] general-purpose');
  assert.equal(p.$('[data-step="review"] [title="Move down"]').disabled, true);
  p.$('[data-step="review"] [title="Remove step"]').click();

  const list = () => p.$('[data-key="b1.list"]');
  assert.deepEqual(
    [...list().options].map((o: any) => o.textContent),
    ['the one in your request', 'a new one that step 1: Build makes'],
  );
  p.fill('[data-key="b1.item"]', 'task');
  assert.match(p.text('.block > .hint'), /\{task\} in the texts/);
  pick('[data-key="b1.list"]', '+build');
  assert.deepEqual([p.$('[data-key="build.makes"]').value, list().value], ['tasks', 'tasks']);
  // Typing another name, also when it is empty for a moment.
  p.fill('[data-key="build.makes"]', '');
  p.fill('[data-key="build.makes"]', 'jobs');
  assert.equal(list().selectedOptions[0].textContent, 'jobs, from step 1: Build');
  p.button('Save').click();
  await p.settle(10);
  const w = p.calls.find((c) => c.name === 'workflows.save')!.args[0].workflow;
  assert.deepEqual([w.steps[0].makes, w.flow[1].list, w.flow[1].item], ['jobs', 'jobs', 'task']);

  // Without the loop its steps stay.
  p.button('Edit').click();
  p.$('.block [title="Remove, and keep its steps"]').click();
  assert.equal(now(), 'general-purpose dev');
});

/** Stands in for Blockly: it keeps the blocks, and the test moves them. The real one is tried in test/desktop. */
function pretendBlocks(p: Awaited<ReturnType<typeof open>>) {
  const b = { state: undefined as any, told: undefined as any, groups: [] as string[], opened: 0, notes: [] as string[], loads: 0, list: [] as any[], openedGroup: '' };
  p.window.antiphonBlocks = {
    open(_el: unknown, state: any, groups: any[], told: any) {
      Object.assign(b, { state: structuredClone(state), told, groups: groups.map((g) => g.title), list: groups, opened: b.opened + 1 });
      const lead = () => b.state.blocks.blocks[0];
      return {
        state: () => structuredClone(b.state),
        load: (s: any) => Object.assign(b, { state: structuredClone(s), loads: b.loads + 1 }),
        setData(change: any) {
          for (let x = lead(); x; x = x.next?.block) {
            const d = x.extraState;
            x.extraState = change(d.kind === 'lead' ? { kind: 'lead' } : d.kind === 'step' ? { kind: 'step', id: d.step.id } : { kind: 'block', id: d.block.id }) ?? d;
          }
        },
        setNotes(note: any) {
          b.notes = [];
          for (let x = lead().next?.block; x; x = x.next?.block) {
            const d = x.extraState;
            b.notes.push(Object.values(note(d.kind === 'step' ? { kind: 'step', id: d.step.id } : { kind: 'block', id: d.block.id }, d)).join(' '));
          }
        },
        choose() {},
        setGroups: (now: any[]) => void (b.list = now),
        openGroup: (at: number) => void (b.list[at] && (b.openedGroup = b.list[at].title)),
        undo() {},
        canUndo: () => false,
        zoom() {},
        resize() {},
        close() {},
      };
    },
  };
  return b;
}
/** Nothing is loaded by the simulated browser. */
const script = (p: Awaited<ReturnType<typeof open>>) => p.document.querySelector('head > script[src$="blocks.js"]')!;

test('blocks: chosen with the switch, changed beside them, and saved', async (t) => {
  const set: unknown[] = [];
  const p = await open(t, [savedOne('one')], { 'preferences.set': ((c: unknown) => void set.push(c)) as never });
  const b = pretendBlocks(p);
  assert.ok(p.all('.flow .step').length > 1, 'the cards are what is there first');
  p.button('Blocks').click();
  await p.settle(10);
  assert.deepEqual(set, [{ workflowEditor: 'blocks' }]);
  assert.deepEqual([p.all('.flow').length, p.$('.palette').hidden, p.button('Blocks').getAttribute('aria-pressed')], [0, true, 'true']);
  assert.deepEqual([...b.groups], ['Steps', 'Sub-agents', 'Skills', 'Apps', 'MCP servers', 'Hooks']);
  assert.equal(b.notes[0].split(' ')[0], '1');

  // The settings beside the blocks change the block, and the blocks change the workflow.
  const first = b.state.blocks.blocks[0].next.block;
  b.told.chosen({ kind: 'step', id: first.extraState.step.id });
  p.fill('.blocksDetails textarea', 'Be quick');
  assert.equal(b.state.blocks.blocks[0].next.block.extraState.step.instructions, 'Be quick');
  const rest = b.state.blocks.blocks[0].next;
  b.state.blocks.blocks[0].next = {
    block: { type: 'if', extraState: { kind: 'block', block: { id: 'b1', kind: 'if', condition: 'it rains', do: [], else: [] } }, inputs: { DO: rest } },
  };
  b.told.changed();
  assert.equal(b.opened, 1);
  // A condition without other steps gets a place for them, and keeps it while it is empty.
  b.told.chosen({ kind: 'block', id: 'b1' });
  p.button('+ Else').click();
  const condition = () => b.state.blocks.blocks[0].next.block;
  assert.deepEqual([condition().type, condition().extraState.block.condition], ['ifElse', 'it rains']);
  assert.equal(p.all('.blocksDetails button').filter((x) => x.textContent === '+ Else').length, 0, 'it has one now');
  p.button('Save').click();
  await p.settle(10);
  const w = p.calls.find((c) => c.name === 'workflows.save')!.args[0].workflow;
  assert.equal(w.steps[0].instructions, 'Be quick');
  assert.deepEqual([w.flow.length, w.flow[0].condition, w.flow[0].do.length], [1, 'it rains', w.steps.length]);
});

test('blocks: those that are not connected are never lost or left out without a word', async (t) => {
  const p = await open(t, [savedOne('one'), savedOne('two')], { 'preferences.read': (() => ({ look: 'map', workflowEditor: 'blocks' })) as never, 'preferences.set': (() => {}) as never });
  const b = pretendBlocks(p);
  script(p).dispatchEvent(new p.window.Event('load'));
  await p.settle(10);
  // The last step is pulled off.
  const pullOff = () => {
    let last = b.state.blocks.blocks[0];
    while (last.next.block.next) last = last.next.block;
    b.state.blocks.blocks.push(last.next.block);
    delete last.next;
    b.told.changed();
  };
  pullOff();
  assert.match(p.text('.note'), /One block is not connected to the team lead/);
  p.button('Save').click();
  await p.settle(10);
  assert.equal(p.calls.filter((c) => c.name === 'workflows.save').length, 0);

  // It is still there after a look at another workflow.
  const entry = (name: string) => p.all('.entry').find((e) => e.textContent.startsWith(`/${name}`));
  entry('two').click();
  await p.settle(10);
  entry('one').click();
  await p.settle(10);
  assert.deepEqual([b.opened > 1, b.state.blocks.blocks.length], [true, 2]);

  p.button('Cards').click();
  await p.settle(10);
  assert.match(p.state.asked.at(-1)!, /Switch to the cards/);
  assert.equal(p.all('.flow .step').length, TEMPLATES[1].workflow.steps.length - 1);
});

test('blocks: they are what is there without a choice, and without their script the cards are, and say so', async (t) => {
  const p = await open(t, [savedOne('one')], { 'preferences.read': (() => Promise.reject(new Error('no answer'))) as never });
  script(p).dispatchEvent(new p.window.Event('error'));
  await p.settle(10);
  assert.ok(p.all('.flow .step').length > 1);
  assert.match(p.text('.page-workflows'), /The blocks can't be shown: its script could not be loaded. Here are the cards/);
});

test('a new sub-agent is made in the editor, for where the workflow works, and what was typed stays after a problem', async (t) => {
  const agents = [agent('dev'), agent('mine', 'user')];
  let problem = 'there is one with this name';
  const p = await open(t, [savedOne('one', { source: 'user' })], {
    'preferences.read': (() => ({ look: 'map', workflowEditor: 'blocks' })) as never,
    'agents.list': () => ({ agents, projectDir: '', userDir: '' }),
    'agents.save': ({ settings, source }) => {
      if (problem) throw new Error(problem);
      agents.push(agent(settings.name, source));
      return agents.at(-1)!;
    },
  });
  const b = pretendBlocks(p);
  script(p).dispatchEvent(new p.window.Event('load'));
  await p.settle(10);
  assert.deepEqual([...b.list[1].parts.map((x: any) => x.label)], ['In this project', 'Personal, in all projects', 'Always there']);
  assert.equal(b.list[1].parts[0].blocks[0].fields.NOTE, 'About dev');

  b.told.create(1);
  assert.equal(p.$('[data-key="newAgent.source"]').value, 'user');
  p.fill('[data-key="newAgent.name"]', 'link-checker');
  p.fill('[data-key="newAgent.about"]', 'Checks links');
  p.fill('[data-key="newAgent.prompt"]', 'Open every link.');
  p.button('Create').click();
  await p.settle(10);
  assert.match(p.text('.newAgent .note'), /there is one with this name/);
  assert.equal(p.$('[data-key="newAgent.name"]').value, 'link-checker');
  problem = '';
  p.button('Create').click();
  await p.settle(20);
  assert.equal(p.$('.newAgent'), null);
  const names = (label: string) => [...b.list[1].parts.find((x: any) => x.label === label).blocks.map((x: any) => x.extraState.member.agent)];
  assert.deepEqual([names('Personal, in all projects'), b.openedGroup], [['mine', 'link-checker'], 'Sub-agents']);

  // The menu of a step has it too, and puts the new one there.
  const step = b.state.blocks.blocks[0].next.block.extraState.step.id;
  b.told.chosen({ kind: 'step', id: step });
  p.fill(`[data-key="${step}.add"]`, ' new');
  p.fill('[data-key="newAgent.name"]', 'second');
  p.fill('[data-key="newAgent.about"]', 'x');
  p.fill('[data-key="newAgent.prompt"]', 'x');
  p.button('Create').click();
  await p.settle(20);
  assert.match(JSON.stringify(b.state), /"agent":"second"/);
});

test('cards: an agent gets a skill for this workflow, and a step a command', async (t) => {
  let sent: any;
  const p = await open(t, [savedOne('build')], {
    'workflows.save': (o) => {
      sent = o.workflow;
      return savedOne('build', o.workflow);
    },
  });
  const pick = (el: HTMLSelectElement, value: string) => {
    el.value = value;
    el.dispatchEvent(new p.window.Event('change', { bubbles: true }));
  };
  p.$('.member .memberOpen').click();
  const menu = p.$('[data-key$=".0.skills"]') as HTMLSelectElement;
  assert.deepEqual(
    [...menu.querySelectorAll('optgroup')].map((g) => [g.label, g.textContent]),
    [
      ['In this project', 'tdd'],
      ['From the plugin crew', 'crew:style'],
    ],
  );
  pick(menu, 'crew:style');
  assert.match(p.$('.member').textContent!, /Skills: crew:style/);
  p.$('[data-key$=".addHook"]').click();
  p.button('Save').click();
  await p.settle(5);
  assert.equal(sent, undefined);
  assert.match(p.text('.main'), /a hook has no command/);
  const command = p.$('[data-key$=".hook0.command"]') as HTMLInputElement;
  command.value = 'npm test';
  command.dispatchEvent(new p.window.Event('input', { bubbles: true }));
  pick(p.$('[data-key$=".hook0.onFail"]') as HTMLSelectElement, 'ask');
  p.button('Save').click();
  await p.settle(5);
  // From the page, which has classes of its own.
  assert.deepEqual(structuredClone([sent!.steps[0].members[0].skills, sent!.steps[0].hooks]), [['crew:style'], [{ command: 'npm test', onFail: 'ask' }]]);
});

test('blocks: skills and hooks can be dragged in, and have their settings beside the blocks', async (t) => {
  const one = savedOne('build');
  one.steps[0].hooks = [{ command: 'npm test', onFail: 'fix', maxRounds: 2 }];
  one.steps[0].members[0].skills = ['tdd', 'gone'];
  const p = await open(t, [], {
    'workflows.list': () => ({ workflows: [one], projectDir: '', userDir: '', drafts: [] }),
    'preferences.read': () => ({ look: 'map', workflowEditor: 'blocks' }) as any,
  });
  const b = pretendBlocks(p);
  p.$('.main .template').click();
  p.button('Edit').click();
  script(p)?.dispatchEvent(new p.window.Event('load'));
  await p.settle(10);
  assert.deepEqual([...b.groups], ['Steps', 'Sub-agents', 'Skills', 'Apps', 'MCP servers', 'Hooks']);
  assert.deepEqual(
    [...b.list[2].parts].map((x: any) => `${x.label}: ${x.blocks.map((y: any) => y.extraState.skill).join()}`),
    ['In this project: tdd', 'From the plugin crew: crew:style'],
  );
  const step = one.steps[0].id;
  b.told.chosen({ kind: 'hook', step, index: 0 });
  assert.equal((p.$('.blocksDetails [data-key$=".command"]') as HTMLInputElement).value, 'npm test');
  assert.match(p.$('.blocksDetails').textContent!, /asks you once/);
  b.told.chosen({ kind: 'skill', step, member: 0, index: 1 });
  assert.match(p.$('.blocksDetails').textContent!, /gone[\s\S]*was not found/);
});

test('blocks: an MCP server beside an agent, a step or the lead has its settings, and says what is wrong', async (t) => {
  const one = savedOne('build');
  one.lead.mcp = ['playwright'];
  one.steps[0].mcp = ['gone'];
  one.steps[0].members = [{ agent: 'dev', model: '', effort: '', task: '', skills: ['tdd'], mcp: ['playwright'] }];
  const calls: string[] = [];
  const savedAgents: any[] = [];
  let allowed = false;
  const list = () => [{ name: 'playwright', command: 'npx it', keys: [], about: 'Opens pages', builtIn: true, allowed }];
  const p = await open(t, [], {
    'workflows.list': () => ({ workflows: [one], projectDir: '', userDir: '', drafts: [] }),
    'agents.list': () => ({ agents: [{ ...agent('dev'), tools: ['Read'] }], projectDir: '', userDir: '' }),
    'preferences.read': () => ({ look: 'map', workflowEditor: 'blocks' }) as any,
    'mcp.list': list,
    'mcp.allow': ({ name }) => {
      calls.push(name);
      allowed = true;
      return list();
    },
    'mcp.test': () => ({ tools: ['a', 'b'] }),
    'agents.save': (x) => (savedAgents.push(x), { ...agent('dev'), ...x.settings }),
  });
  const b = pretendBlocks(p);
  p.$('.main .template').click();
  p.button('Edit').click();
  script(p)?.dispatchEvent(new p.window.Event('load'));
  await p.settle(10);
  assert.deepEqual(
    [...b.list[4].parts[0].blocks].map((x: any) => x.extraState.server),
    ['playwright'],
  );
  const step = one.steps[0].id;
  const details = () => p.$('.blocksDetails').textContent!;
  b.told.chosen({ kind: 'server', index: 0 });
  assert.match(details(), /playwright.*whole team/);
  assert.doesNotMatch(details(), /lists the tools/);
  p.button('Allow…').click();
  await p.settle(10);
  assert.deepEqual(calls, ['playwright']);
  p.button('Test').click();
  await p.settle(10);
  assert.match(details(), /It works, and has 2 tools/);
  b.told.chosen({ kind: 'server', step, index: 0 });
  assert.match(details(), /gone.*all agents of step 1.*no MCP server called gone/);
  b.told.chosen({ kind: 'server', step, member: 0, index: 0 });
  assert.match(details(), /for dev.*lists the tools it may use/);
  p.button('Add it to the tools of dev').click();
  await p.settle(10);
  assert.deepEqual(JSON.parse(JSON.stringify(savedAgents.map((a) => a.settings.tools))), [['Read', 'mcp__workflow-playwright']]);
});

test('blocks: an app has a list of its own, and its settings say what the agent can do there', async (t) => {
  const one = savedOne('build');
  one.steps[0].members = [{ agent: 'dev', model: '', effort: '', task: '', mcp: ['perplexity'] }];
  const p = await open(t, [], {
    'workflows.list': () => ({ workflows: [one], projectDir: '', userDir: '', drafts: [] }),
    'agents.list': () => ({ agents: [agent('dev')], projectDir: '', userDir: '' }),
    'preferences.read': () => ({ look: 'map', workflowEditor: 'blocks' }) as any,
    'mcp.list': () => [{ name: 'perplexity', app: 'Perplexity', about: 'Uses the app Perplexity', command: '', keys: [], builtIn: false, allowed: true }],
    'mcp.test': () => ({ tools: ['look'] }),
  });
  const b = pretendBlocks(p);
  p.$('.main .template').click();
  p.button('Edit').click();
  script(p)?.dispatchEvent(new p.window.Event('load'));
  await p.settle(10);
  assert.deepEqual(
    [3, 4].map((i) => [...b.list[i].parts[0].blocks].map((x: any) => x.extraState.server)),
    [['perplexity'], []],
  );
  b.told.chosen({ kind: 'server', step: one.steps[0].id, member: 0, index: 0 });
  const details = () => p.$('.blocksDetails').textContent!;
  assert.match(details(), /perplexity.*for dev.*Uses the app Perplexity.*use no other app/);
  assert.equal(p.$('.blocksDetails .serverCommand'), null);
  p.button('Test').click();
  await p.settle(10);
  assert.match(details(), /agents can reach this app/);
});

test('cards: MCP servers are added to an agent, a step and the lead, also a new one', async (t) => {
  const kept: unknown[] = [];
  const p = await open(t, [savedOne('build')], {
    'mcp.save': ({ server }) => {
      if (server.name === 'taken') throw new Error('no');
      kept.push(server);
      return [{ ...server, builtIn: false, allowed: true }];
    },
  });
  const id = p.state.files[0].steps[0].id;
  const choose = (key: string, value: string) => {
    const el = p.$(`[data-key="${key}"]`) as any;
    el.value = value;
    el.dispatchEvent(new p.window.Event('change', { bubbles: true }));
  };
  choose('lead.servers', 'playwright');
  choose(`${id}.servers`, 'playwright');
  p.$(`[data-key="${id}.member0"]`).click();
  choose(`${id}.0.servers`, '+');
  p.window.HTMLDialogElement.prototype.showModal ??= () => {};
  await p.settle(5);
  p.fill('[data-key="newServer.name"]', 'My Server');
  p.$('.newServer .actions button').click();
  assert.match(p.$('.newServer [role=alert]').textContent!, /lower case/);
  p.fill('[data-key="newServer.name"]', 'mine');
  p.fill('[data-key="newServer.command"]', 'node "/a b/it.js"');
  p.fill('[data-key="newServer.keys"]', 'TOKEN, OTHER');
  p.$('.newServer .actions button').click();
  await p.settle(10);
  assert.deepEqual(JSON.parse(JSON.stringify(kept)), [{ name: 'mine', command: 'node "/a b/it.js"', keys: ['TOKEN', 'OTHER'] }]);
  p.button('Save').click();
  await p.settle(10);
  const w = p.state.files[0];
  assert.deepEqual(JSON.parse(JSON.stringify([w.lead.mcp, w.steps[0].mcp, w.steps[0].members[0].mcp])), [['playwright'], ['playwright'], ['mine']]);
});
