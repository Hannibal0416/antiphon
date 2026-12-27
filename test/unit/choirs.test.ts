import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import type { DeskChat } from '@antiphon/shared/desk/messages';
import { attributesOf, COLORS } from '@antiphon/shared/desk/style';
import { onStage } from '@antiphon/ui/choirs/home';
import { openDesk, projectOf, STYLE } from '../helpers/desk';
import { openHub } from '../helpers/hub';

// The style "Two choirs": its colors, the singers above a chat, and the look of Home.

const chat = (n: number, state: DeskChat['state'] = ''): DeskChat => ({ id: `chat${n}`, title: `Chat ${n}`, agent: 'claude', state });

test('colors: the files are those that the script makes, and every text can be read on its ground', async () => {
  // It throws if a contrast is too low.
  const { files, contrast } = (await import(path.resolve('scripts/colorPairs.mjs'))) as { files(): Record<string, string>; contrast(a: string, b: string): number };
  assert.equal(Math.round(contrast('#000000', '#ffffff')), 21);
  const made = files();
  for (const [file, text] of Object.entries(made)) assert.equal(fs.readFileSync(file, 'utf8'), text, `run "node scripts/colorPairs.mjs" to make ${file} again`);
  const [app, look] = Object.values(made);
  for (const id of Object.keys(COLORS)) assert.equal(app.split(`[data-colors="${id}"]`).length, 3, `${id} has colors for the light and for the dark`);
  // The drawings are also in VS Code, with a look of Home.
  for (const name of ['night', 'day', 'seam', 'moon', 'hill', 'acc', 'star']) for (const css of [app, look]) assert.match(css, new RegExp(`--c-${name}: `), name);
});

test('style: a page has only the attributes that its rules look for', () => {
  assert.deepEqual(attributesOf(STYLE), { style: 'choirs', colors: 'paper', calm: undefined, scene: 'auto' });
  assert.deepEqual(attributesOf({ style: 'plain', colors: 'rose', calm: true, scene: '3d' }), { style: 'plain', colors: undefined, calm: '', scene: '3d' });
});

test('choir: where there is no room for all, those that wait or work are there, and the one in front', () => {
  const all = ['', 'done', '', 'live', 'you', ''].map((state, i) => ({ i, state: state as DeskChat['state'] }));
  const on = (most: number, front?: number) => onStage(all, most, front === undefined ? undefined : all[front]).map((c) => c.i);
  assert.deepEqual([on(6), on(3), on(2, 5), on(1)], [[0, 1, 2, 3, 4, 5], [1, 3, 4], [4, 5], [4]]);
});

test('desk: the chats sing above the one that is open, and the user walks to it', () => {
  const d = openDesk({ width: 1000 });
  const project = projectOf('p1', { chats: [chat(1), chat(2, 'you'), chat(3, 'live')] });
  const show = (page: string, more: object = {}) => d.state({ projects: [project], front: { project: 'p1', page }, ...more });
  const singers = () => d.all('.band .c-singer').map((e) => `${e.getAttribute('aria-label')}${e.getAttribute('aria-current') ? ' *' : ''}`);
  show('chat1');
  assert.deepEqual(singers(), ['Chat 1 *', 'Chat 2, waits for you', 'Chat 3, works']);
  assert.equal(d.$('.c-walk'), null, 'at first the user is there already');
  const [, second] = d.all('.band .c-singer');
  d.said();
  second.focus();
  second.dispatchEvent(new d.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.deepEqual(d.said(), [{ type: 'front', project: 'p1', page: 'chat2' }]);
  // Nothing is drawn again without a reason, or a singer would lose the cursor.
  show('chat1');
  assert.equal(d.all('.band .c-singer')[1], second);
  show('chat2');
  assert.deepEqual(singers(), ['Chat 1', 'Chat 2, waits for you *', 'Chat 3, works']);
  // Not on the pages, not in Reading, not without the singers, and not in the other style.
  const hidden = () => d.$('.band').hidden;
  assert.equal(hidden(), false);
  show('hub');
  assert.equal(hidden(), true);
  show('chat2', { layout: 'read' });
  assert.equal(hidden(), true);
  for (const layout of ['side', 'tabs', 'wall']) {
    show('chat2', { layout });
    assert.equal(hidden(), false, layout);
  }
  d.press('Show the singers');
  assert.deepEqual(d.said().at(-1), { type: 'setting', name: 'calm', value: true });
  show('chat2', { style: { ...STYLE, calm: true } });
  assert.deepEqual([hidden(), d.button('Show the singers').getAttribute('aria-pressed'), 'calm' in d.document.documentElement.dataset], [true, 'false', true]);
  show('chat2', { style: { ...STYLE, style: 'plain' } });
  assert.deepEqual(
    [hidden(), d.document.documentElement.dataset.style, d.document.documentElement.dataset.colors, d.all('.top [aria-label="Show the singers"]').length],
    [true, 'plain', undefined, 0],
  );
  assert.deepEqual(d.errors, []);
});

test('desk: a page is told its style when it is there, and each time it changes', () => {
  const d = openDesk();
  const show = (style = STYLE) => d.state({ projects: [projectOf('p1', { chats: [chat(1)] })], front: { project: 'p1', page: 'chat1' }, style });
  show();
  const frame = d.$('iframe');
  const told: string[] = [];
  frame.contentWindow.postMessage = (m: any) => m.type === 'style' && told.push(`${m.style.style} ${m.style.colors}`);
  // It can have been made before the last change, and only listen now.
  d.window.dispatchEvent(new d.window.MessageEvent('message', { data: { type: 'ready' }, source: frame.contentWindow }));
  show();
  show({ ...STYLE, colors: 'sky' });
  show({ ...STYLE, colors: 'sky' });
  assert.deepEqual(told, ['choirs paper', 'choirs sky']);
});

test('desk: with more chats than room, the one in front is always there', () => {
  const d = openDesk({ width: 484 });
  d.state({ projects: [projectOf('p1', { chats: Array.from({ length: 20 }, (_, i) => chat(i + 1, i === 3 ? 'you' : '')) })], front: { project: 'p1', page: 'chat20' } });
  const shown = d.all('.band .c-singer').map((e) => e.dataset.key);
  assert.ok(shown.length > 3 && shown.length < 12, String(shown.length));
  assert.ok(shown.includes('p1/chat4') && shown.at(-1) === 'p1/chat20');
  assert.equal(d.all('.band .c-singer').at(-1).getAttribute('aria-current'), 'page');
});

test('desk: a style is chosen from the menu of the layouts, and a pair by what it looks like', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('p1', { chats: [chat(1)] })], front: { project: 'p1', page: 'chat1' } });
  d.said();
  d.$('button.layout').click();
  d.press('Style and colors…');
  assert.deepEqual(d.said(), [{ type: 'loadSettings' }]);
  const choices = Object.entries(COLORS).map(([value, label]) => ({ value, label }));
  d.hear({
    type: 'settings',
    items: [
      { name: 'style', about: 'x', type: 'choice', choices: [{ value: 'choirs', label: 'Two choirs' }], usual: 'choirs', value: 'choirs' },
      { name: 'colors', about: 'x', type: 'choice', choices, usual: 'paper', value: 'paper' },
      { name: 'homeIn3d', about: 'x', type: 'choice', choices: [{ value: 'auto', label: 'Auto' }], usual: 'auto', value: 'auto' },
    ],
  });
  assert.equal(d.document.activeElement.dataset.setting, 'style');
  assert.match(d.text('.settings'), /Home in 3D/);
  assert.deepEqual(
    d.all('.sample').map((e) => e.dataset.colors),
    Object.keys(COLORS),
  );
  assert.equal(d.text('.swatch:has(:checked)'), 'Black and paper');
  const mint = d.all('.swatch input')[4];
  mint.checked = true;
  mint.dispatchEvent(new d.window.Event('change'));
  assert.deepEqual(d.said(), [{ type: 'setting', name: 'colors', value: 'mint' }]);
  assert.deepEqual(d.errors, []);
});

test('Home: the open chats sing, a press opens one, and only they are loaded again when one works', async (t) => {
  let chats = [
    { id: 1, title: 'Fix the total', agent: 'claude', state: '' },
    { id: 4, title: '', agent: 'codex', state: 'you' },
  ];
  const empty = { workflows: [], agents: [], projectDir: '', userDir: '' };
  const p = await openHub('home', {
    'preferences.read': () => ({ look: 'choirs' }) as any,
    'inbox.list': () => ({ connectors: [], events: [], workflows: [], assistants: [], repo: '' }) as any,
    'runs.list': () => [],
    'workflows.list': () => empty as any,
    'agents.list': () => empty as any,
    'assistants.list': () => [],
    'accounts.signedIn': () => ['claude'] as any,
    'chats.list': () => chats as any,
    'chats.show': () => {},
  });
  t.after(() => p.close());
  await p.settle(30);
  const singers = () => p.all('.choirs .c-singer').map((e) => e.getAttribute('aria-label'));
  assert.deepEqual(singers(), ['Fix the total', 'New chat, waits for you']);
  p.all('.choirs .c-singer')[1].dispatchEvent(new p.window.Event('click'));
  await p.settle(10);
  assert.deepEqual(p.calls.at(-1), { name: 'chats.show', args: [{ id: 4 }] });
  p.calls.length = 0;
  chats = [{ ...chats[0], state: 'live' }];
  p.post({ type: 'changed', topic: 'chats' });
  await p.settle(20);
  assert.deepEqual([singers(), p.calls.map((c) => c.name)], [['Fix the total, works'], ['chats.list']]);
  chats = [];
  p.post({ type: 'changed', topic: 'chats' });
  await p.settle(20);
  assert.match(p.text('.choirs'), /Nobody sings yet/);
  assert.deepEqual(p.errors, []);
});
