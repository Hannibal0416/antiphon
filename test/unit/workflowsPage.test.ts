import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { AgentInfo } from '@antiphon/shared/library/api';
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
    'workflows.list': () => ({ workflows: state.files, projectDir: '', userDir: '', drafts }),
    'workflows.keepDrafts': () => {},
    'workflows.teamSettings': () => [],
    'workflows.asking': () => ({ connected: {}, places: {} }),
    'workflows.ready': () => [],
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
  p.button('Start with an empty one in the editor').click();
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
  p.button('Start with an empty one in the editor').click();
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
  assert.ok(p.$('.wizard'));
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
  p.button('Start with an empty one in the editor').click();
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
  next();
  assert.match(p.text('.wizard .note'), /Create the new agent first/);
  p.fill('[data-key="wizard.new.name"]', 'Bad Name');
  p.button('Create agent').click();
  assert.match(p.text('.wizard .note'), /lower case/);
  p.fill('[data-key="wizard.new.name"]', 'link-checker');
  p.fill('[data-key="wizard.new.about"]', 'Checks links');
  p.fill('[data-key="wizard.new.prompt"]', 'Open every link.');
  p.button('Create agent').click();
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
