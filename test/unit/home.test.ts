import { workspace } from 'vscode';
import { readBackground } from '@antiphon/core/config';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import type { Preferences } from '@antiphon/shared/preferences/api';
import { graphOf, type HomeData } from '@antiphon/ui/hub/home/graph';
import { place } from '@antiphon/ui/hub/home/place';
import { BUILT } from '../helpers/built';
import { openHub } from '../helpers/hub';

// Every look is tested in the same way and none by its name, so one can be taken out without changing this file.

const agent = (name: string, more: object = {}) => ({
  file: `/a/${name}.md`,
  name,
  ref: name,
  description: '',
  source: 'project',
  editable: true,
  model: '',
  effort: '',
  skills: [],
  color: '',
  prompt: '',
  extra: '',
  ...more,
});
const flow = (name: string, agents: string[], more: object = {}) => ({
  file: `/w/${name}.md`,
  name,
  description: '',
  track: true,
  source: 'project',
  editedByHand: false,
  lead: { agent: '', instructions: '' },
  steps: [{ id: '1', kind: 'agents', title: 'Do it', instructions: '', members: agents.map((a) => ({ agent: a, model: '', effort: '', task: '', ...more })) }],
});
const run = (workflow: string, more: object = {}) => ({
  id: `r ${workflow}`,
  workflow,
  title: 'x',
  request: 'x',
  state: 'working',
  live: 'here',
  thisProject: true,
  at: 0,
  steps: [{ title: 'Do it', agents: [] }],
  agents: [],
  started: 1,
  updated: 1,
  ...more,
});
const connector = (id: string, more: object = {}) => ({ id, kind: 'slack', name: 'help', channel: 'C1', word: '', every: 5, active: true, from: '', ...more });
const data = (more: object = {}): HomeData =>
  ({ inbox: { connectors: [], events: [], workflows: [], assistants: [], repo: '' }, waiting: 0, runs: [], workflows: [], agents: [], assistants: [], chats: [], ...more }) as HomeData;
const inboxOf = (...connectors: object[]) => ({ connectors, events: [], workflows: [], assistants: [], repo: '' });

test('an empty project shows what can be made', () => {
  const g = graphOf(data());
  assert.deepEqual(
    g.nodes.map((n) => [n.column, n.name, n.state, n.tab]),
    [
      [0, 'No connector', 'off', 'connectors'],
      [1, 'Inbox', 'ready', 'inbox'],
      [2, 'No workflow', 'off', 'workflows'],
      [3, 'No sub-agent', 'off', 'agents'],
    ],
  );
});

test('the map says who works, who waits for the user, and how things are connected', () => {
  const g = graphOf(
    data({
      inbox: inboxOf(
        connector('c', { assistant: 'scout' }),
        connector('g', { kind: 'github', repo: 'a/b', auto: { workflows: ['fix'], from: 'team', limit: 1 } }),
        connector('off', { active: false }),
        connector('bad', { problem: 'no' }),
      ),
      waiting: 2,
      assistants: [{ name: 'scout', agent: 'copilot' }],
      workflows: [flow('fix', ['dev']), flow('look', ['dev', 'qa']), flow('idle', ['qa'])],
      agents: [agent('dev', { by: { agent: 'antigravity', model: '', effort: '' } }), agent('qa'), agent('alone')],
      runs: [run('/fix', { agents: [{ name: 'dev', status: 'running' }] }), run('/look', { state: 'waiting' }), run('/idle', { thisProject: false })],
    }),
  );
  const of = (id: string) => g.nodes.find((n) => n.id === id)!;
  assert.deepEqual(
    ['c c', 'c off', 'c bad', 'inbox', 'w /w/fix.md', 'w /w/look.md', 'w /w/idle.md', 's dev', 's qa', 's alone'].map((id) => [of(id).about, of(id).state]),
    [
      ['#help', 'ready'],
      ['Inactive', 'off'],
      ['Could not be read', 'you'],
      ['2 wait for you', 'you'],
      ['Step 1 of 1', 'live'],
      ['Waits for you', 'you'],
      ['1 step', 'ready'],
      ['Antigravity, working', 'live'],
      ['The lead’s own agent', 'ready'],
      ['In no workflow', 'ready'],
    ],
  );
  assert.deepEqual([of('w /w/fix.md').tab, of('w /w/fix.md').key, of('w /w/idle.md').tab, of('w /w/idle.md').key, of('s dev').key], ['runs', 'r /fix', 'workflows', '/w/idle.md', '/a/dev.md']);
  const lines = g.edges.map((e) => `${e.from} > ${e.to}${e.live ? ' live' : ''}`);
  for (const l of ['c c > inbox live', 'c off > inbox', 'inbox > a scout', 'inbox > w /w/fix.md', 'w /w/fix.md > s dev live', 'w /w/look.md > s dev'])
    assert.ok(lines.includes(l), `${l} in ${lines.join(', ')}`);
});

test('of many it keeps the ones that matter, and one stands for the rest', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const g = graphOf(data({ workflows: names.map((n) => flow(n, [])), runs: [run('/g')] }));
  const column = g.nodes.filter((n) => n.column === 2);
  assert.equal(column.length, 5);
  assert.ok(
    column.some((n) => n.name === '/g'),
    'the one that works is there',
  );
  assert.deepEqual([column.at(-1)!.name, column.at(-1)!.tab, column.at(-1)!.key], ['3 more', 'workflows', undefined]);
  const shown = new Set(g.nodes.map((n) => n.id));
  assert.ok(g.edges.every((e) => shown.has(e.from) && shown.has(e.to)));
});

test('nothing is on top of something else or outside, however wide the page is', () => {
  const g = graphOf(data({ inbox: inboxOf(connector('1'), connector('2'), connector('3')), workflows: ['a', 'b', 'c', 'd', 'e'].map((n) => flow(n, [`x${n}`])) }));
  for (const width of [280, 360, 600, 820, 1000, 1600]) {
    const p = place(g, width);
    const boxes = [...p.at.values()];
    assert.equal(boxes.length, g.nodes.length);
    for (const b of boxes) assert.ok(b.x - p.box.width / 2 >= 0 && b.x + p.box.width / 2 <= width && b.y - p.box.height / 2 >= 0 && b.y + p.box.height / 2 <= p.height, `inside at ${width}`);
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) >= p.box.width || Math.abs(a.y - b.y) >= p.box.height, `apart at ${width}`);
  }
});

const PREFERENCES: Preferences = {
  workflowEditor: 'cards',
  look: 'gone',
  agent: '',
  permissionMode: 'ask',
  sessionOnStart: 'ask',
  shareEditor: true,
  orchestrator: true,
  memory: true,
  askAssistants: true,
  browser: true,
  resumeAfterLimit: true,
  micMode: 'handsFree',
  replyMode: 'voice',
  bargeIn: true,
  voice: '',
  speechRate: 190,
  silenceSeconds: 1.5,
  language: 'auto',
  displayLanguage: 'auto',
  maxBackgroundRuns: 3,
  worktrees: true,
  backgroundAgent: '',
  backgroundModel: '',
  schedules: false,
  keepAwake: 'off',
  projectsFolder: '~/workspace',
};
async function page(tab: 'home' | 'preferences', more: object = {}) {
  const now = { ...PREFERENCES };
  const p = await openHub(tab, {
    'preferences.read': () => now,
    'preferences.set': (x) => {
      Object.assign(now, x);
      setTimeout(() => p.post({ type: 'changed', topic: 'preferences' }));
    },
    'preferences.openAll': () => {},
    'preferences.chooseVoice': () => {},
    'preferences.trustProjects': () => {},
    'inbox.list': () => ({ ...inboxOf(connector('c')), events: [{ id: 'e', state: 'ask', title: 'Q', at: '' }] }) as any,
    'runs.list': () => [run('/fix', { state: 'waiting' })] as any,
    'workflows.list': () => ({ workflows: [flow('fix', ['dev'])], projectDir: '', userDir: '' }) as any,
    'agents.list': () => ({ agents: [agent('dev')], projectDir: '', userDir: '' }) as any,
    'assistants.list': () => [],
    'accounts.signedIn': () => ['claude'] as any,
    ...more,
  });
  await p.settle(20);
  return { p, now };
}

test('Preferences begins with the display language, in VS Code’s words', async (t) => {
  const { p } = await page('preferences');
  t.after(() => p.close());
  assert.deepEqual(
    p
      .all('.prefs h2')
      .slice(0, 2)
      .map((x) => x.textContent),
    ['Display language', 'Look'],
  );
  const list = p.$('[data-key=displayLanguage]');
  assert.equal(list.closest('label').querySelector('span').textContent, 'Show Antiphon in');
  assert.deepEqual(
    [...list.options].map((o: HTMLOptionElement) => [o.value, o.text]),
    [
      ['auto', 'The same as VS Code'],
      ['en', 'English'],
      ['zh-TW', '繁體中文'],
      ['zh-CN', '简体中文'],
      ['ja', '日本語'],
      ['de', 'Deutsch'],
    ],
  );
  assert.equal(list.value, 'auto');
  assert.equal(
    list.closest('label').querySelector('.hint').textContent,
    'It counts for the chat and the menu behind the logo; these pages are in English. Chats that you open after a change use it. Reload the window to change the open ones and the menu.',
  );
  assert.deepEqual(p.errors, []);
});

test('a display language is saved at once and alone, and one set elsewhere is shown', async (t) => {
  const { p, now } = await page('preferences');
  t.after(() => p.close());
  const list = () => p.$('[data-key=displayLanguage]');
  p.fill('[data-key=displayLanguage]', 'de');
  await p.settle(20);
  assert.deepEqual([now.displayLanguage, now.language, list().value], ['de', 'auto', 'de']);
  p.fill('[data-key=displayLanguage]', 'auto');
  await p.settle(20);
  assert.equal(now.displayLanguage, 'auto');
  now.displayLanguage = 'ja';
  p.post({ type: 'changed', topic: 'preferences' });
  await p.settle(20);
  assert.equal(list().selectedOptions[0].text, '日本語');
  assert.deepEqual(p.errors, []);
});

test('an unknown display language shows as the first choice, and is kept until one is chosen', async (t) => {
  const { p } = await page('preferences', { 'preferences.read': () => ({ ...PREFERENCES, displayLanguage: 'fr' }) });
  t.after(() => p.close());
  assert.equal(p.$('[data-key=displayLanguage]').value, 'auto');
  assert.equal(
    p.calls.find((c) => c.name === 'preferences.set'),
    undefined,
  );
});

test('a preference that can’t be saved is said so, and what is saved is shown again', async (t) => {
  const { p } = await page('preferences', {
    'preferences.set': () => {
      throw new Error('the settings file is read-only');
    },
  });
  t.after(() => p.close());
  p.fill('[data-key=displayLanguage]', 'de');
  await p.settle(30);
  assert.equal(p.$('#problem').hidden, false);
  assert.match(p.text('#problem'), /^Could not change the setting: the settings file is read-only/);
  assert.equal(p.$('[data-key=displayLanguage]').value, 'auto');
});

test('a folder that couldn’t be saved is shown once it is saved elsewhere', async (t) => {
  const { p, now } = await page('preferences', {
    'preferences.set': () => {
      throw new Error('the settings file is read-only');
    },
  });
  t.after(() => p.close());
  p.fill('[data-key=projectsFolder]', '~/code');
  await p.settle(30);
  assert.equal(p.$('[data-key=projectsFolder]').value, '~/workspace');
  now.projectsFolder = '~/code';
  p.post({ type: 'changed', topic: 'preferences' });
  await p.settle(30);
  assert.equal(p.$('[data-key=projectsFolder]').value, '~/code');
});

test('each look can be chosen and shows Home; one that is gone becomes the first', async (t) => {
  const { p, now } = await page('preferences');
  t.after(() => p.close());
  const looks = p.all('.lookChoice').map((x) => x.dataset.key);
  assert.ok(looks.length >= 1);
  assert.deepEqual(
    p.all('.lookChoice[aria-pressed=true]').map((x) => x.dataset.key),
    [looks[0]],
    'the setting names a look that is not there',
  );
  for (const key of looks) {
    p.$('[data-tab=preferences]').click();
    await p.settle(20);
    p.$(`[data-key="${key}"]`).click();
    await p.settle(20);
    assert.equal(`look.${now.look}`, key);
    assert.deepEqual(
      p.all('.lookChoice[aria-pressed=true]').map((x) => x.dataset.key),
      [key],
    );
    p.$('[data-tab=home]').click();
    await p.settle(20);
    assert.equal(p.$('.homePicture').children.length, 1, `${key} shows one thing`);
    assert.match(p.text('.homeNext'), /1 item in the Inbox waits for you.*1 run is working, 1 of them waits for you/);
  }
  assert.deepEqual(p.errors, []);
});

test('where 3D does not work, or stops working, the flat map is there', async (t) => {
  const with3d = async () => {
    const { p } = await page('home', { 'preferences.read': () => ({ ...PREFERENCES, look: '3d' }) });
    t.after(() => p.close());
    assert.match(p.text('.homePicture'), /Loading the 3D map/);
    return { p, script: p.$('script[src$="map3d.js"]') };
  };
  const none = await with3d();
  none.script.dispatchEvent(new none.p.window.Event('error'));
  await none.p.settle(10);
  assert.match(none.p.text('.look3dNote'), /flat, because 3D doesn't work here: its script could not be loaded\.$/);
  assert.ok(none.p.$('.lookMap .node'));

  const lost = await with3d();
  const did: string[] = [];
  lost.p.window.antiphonMap3d = {
    show(host: HTMLElement) {
      host.append(lost.p.document.createElement('canvas'));
      return { update: () => did.push('update'), close: () => did.push('close') };
    },
  };
  lost.script.dispatchEvent(new lost.p.window.Event('load'));
  await lost.p.settle(10);
  assert.equal(lost.p.$('.look3dNote'), null);
  lost.p.$('canvas').dispatchEvent(new lost.p.window.Event('webglcontextlost'));
  assert.deepEqual([did, !!lost.p.$('.lookMap .node'), lost.p.$('canvas')], [['close'], true, null]);
  assert.deepEqual([none.p.errors, lost.p.errors], [[], []]);
});

test('what is on Home leads to its page', async (t) => {
  const { p } = await page('home');
  t.after(() => p.close());
  p.button('Open Inbox').click();
  await p.settle(10);
  assert.equal(p.text('#heading h1'), 'Inbox');
  p.$('[data-tab=home]').click();
  await p.settle(20);
  p.button('Open Runs').click();
  assert.equal(p.text('#heading h1'), 'Runs');
  assert.deepEqual(p.errors, []);
});

test('background work gets an agent and a model of its own', async (t) => {
  const { p, now } = await page('preferences', {
    'accounts.signedIn': () => ['claude', 'copilot'],
    'accounts.models': () => [
      { value: '', label: 'Default', description: '', efforts: [] },
      { value: 'gpt-6-luna', label: 'Luna', description: '', efforts: ['low'] },
    ],
  });
  t.after(() => p.close());
  assert.equal(p.$('[data-key=backgroundModel]'), null, 'the agent of the chat has its model');
  p.fill('[data-key=backgroundAgent]', 'copilot');
  await p.settle(30);
  p.fill('[data-key=backgroundModel]', 'gpt-6-luna');
  await p.settle(30);
  assert.deepEqual([now.backgroundAgent, now.backgroundModel, now.agent], ['copilot', 'gpt-6-luna', '']);
  assert.equal(p.$('[data-key=backgroundModel]').value, 'gpt-6-luna');
  p.fill('[data-key=backgroundAgent]', 'claude');
  await p.settle(30);
  assert.deepEqual([now.backgroundAgent, now.backgroundModel], ['claude', ''], 'a model belongs to one agent');
  assert.deepEqual(p.errors, []);
});

test('the setting for background work is read with its model', (t) => {
  const real = workspace.getConfiguration;
  t.after(() => (workspace.getConfiguration = real));
  const read = (o: Record<string, string>) => {
    workspace.getConfiguration = (() => ({ get: (k: string, usual: unknown) => o[k] ?? usual })) as any;
    const b = readBackground();
    return b && [b.agent, b.config.agent, b.config.model, b.model];
  };
  assert.equal(read({ agent: 'claude', backgroundModel: 'x' }), undefined);
  assert.equal(read({ backgroundAgent: 'nobody' }), undefined);
  assert.deepEqual(read({ agent: 'claude', copilotModel: 'big', backgroundAgent: 'copilot' }), ['copilot', 'copilot', 'big', '']);
  assert.deepEqual(read({ copilotModel: 'big', backgroundAgent: 'copilot', backgroundModel: 'small' }), ['copilot', 'copilot', 'small', 'small']);
});

test('without an account, Home says to sign in first', async (t) => {
  const { p } = await page('home', { 'accounts.signedIn': () => [] });
  t.after(() => p.close());
  p.button('Open Accounts').click();
  assert.equal(p.text('#heading h1'), 'Accounts');
});

test('when the Mac stays awake is a choice of three, only where Antiphon runs on it', async (t) => {
  const { p, now } = await page('preferences');
  t.after(() => p.close());
  const choice = p.$('[data-key=keepAwake]');
  assert.deepEqual(
    [...choice.options].map((o: HTMLOptionElement) => [o.value, o.text]),
    [
      ['off', 'Goes to sleep as usual'],
      ['workflows', 'Stays awake while a workflow runs'],
      ['always', 'Never sleeps while a project is open'],
    ],
  );
  assert.equal(choice.value, 'off', 'as before, until the user chooses');
  p.fill('[data-key=keepAwake]', 'workflows');
  await p.settle(20);
  assert.equal(now.keepAwake, 'workflows');
});

test('a preference is saved at once, as the right kind of value', async (t) => {
  const { p, now } = await page('preferences');
  t.after(() => p.close());
  p.fill('[data-key=speechRate]', '240');
  p.fill('[data-key=permissionMode]', 'plan');
  p.$('[data-key=bargeIn]').click();
  await p.settle(20);
  assert.deepEqual([now.speechRate, now.permissionMode, now.bargeIn], [240, 'plan', false]);
  p.fill('[data-key=language]', ' zh ');
  await p.settle(20);
  assert.equal(now.language, 'zh');
  const trust = p.$('[data-key=trustProjects]');
  p.fill('[data-key=projectsFolder]', ' ~/code ');
  await p.settle(20);
  assert.equal(now.projectsFolder, '~/code');
  assert.equal(p.$('[data-key=projectsFolder]').value, '~/code');
  assert.equal(p.$('[data-key=trustProjects]'), trust, 'the page isn’t drawn again, or a press on the button that ends the typing would be lost');
  p.fill('[data-key=projectsFolder]', '');
  await p.settle(20);
  assert.equal(now.projectsFolder, '~/workspace', 'empty is the usual one');
  p.$('[data-key=trustProjects]').click();
  p.$('[data-key=voice]').click();
  p.$('[data-key=all]').click();
  await p.settle(10);
  assert.deepEqual(
    p.calls.map((c) => c.name).filter((n) => /chooseVoice|openAll|trustProjects/.test(n)),
    ['preferences.trustProjects', 'preferences.chooseVoice', 'preferences.openAll'],
  );
  assert.deepEqual(p.errors, []);
});

test('no library for pictures slows the page down', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(BUILT, 'dist/hub.js'), 'utf8'), /WebGLRenderer/);
});
