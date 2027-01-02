import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import type { DeskChat, DeskCommand, DeskEvent, DeskShell, DeskState, DeskStatus, MenuCommand, OwnWindow, Question, DeskOther } from '@antiphon/shared/desk/messages';
import type { Note, Picked } from '@antiphon/shared/screen/picked';
import { fitted } from '../../libs/ui/src/desk/sizes';
import { ownPage } from '@antiphon/ui/desk/address';
import { pathFrom } from '@antiphon/ui/desk/preview';
import { EMPTY } from '@antiphon/ui/desk/state';
import { MOST_IN_FOLDER, Tree } from '@antiphon/ui/desk/tree';
import { onWall } from '@antiphon/ui/desk/wall';
import { Notes } from '@antiphon/ui/desk/notes';
import { openDesk, projectOf } from '../helpers/desk';
import { until } from '../helpers/window';

// The page in the window of the desktop app, with its real script: the list, the dialogs and the changes.

const chat = (id: string, state: DeskChat['state'] = '', title = `Chat ${id}`): DeskChat => ({ id, title, agent: 'claude', state, singer: 0 });
const PICKED: Picked = {
  id: 7,
  element: { tag: '<b>', selector: '#a', page: 'http://localhost:3000/' },
  name: 'SaveButton',
  box: { x: 10, y: 10, width: 20, height: 20 },
  view: { width: 400, height: 500 },
  place: 'here',
  title: 'Shop',
  picture: 'aa==',
};
const AGENTS = [
  { id: 'claude', name: 'Claude' },
  { id: 'codex', name: 'Codex' },
];

test('desk: without a project it offers recent ones, a new one, and any folder', () => {
  const d = openDesk();
  assert.deepEqual(d.said(), [{ type: 'ready' }]);
  d.state({ recent: [{ folder: '/w/shop', name: 'shop', path: '~/w/shop' }] });
  assert.equal(d.$('.recent').textContent, 'shop~/w/shop');
  d.$('.recent .entry').click();
  d.press('Take shop off this list');
  d.press('Open project…');
  d.press('New project…');
  assert.ok(d.button('Make project').disabled);
  for (const wrong of ['../x', 'a b', '.x', '']) {
    d.type('dialog input', wrong);
    assert.ok(d.button('Make project').disabled, wrong);
  }
  d.type('dialog input', 'garden');
  assert.equal(d.text('dialog .mono'), '~/workspace/garden');
  d.$('dialog form').dispatchEvent(new d.window.Event('submit', { cancelable: true }));
  assert.equal(d.$('dialog'), null);
  const drop = new d.window.Event('drop', { cancelable: true });
  drop.dataTransfer = { files: [{ path: '/w/dropped' }] };
  d.window.dispatchEvent(drop);
  assert.deepEqual(d.said(), [
    { type: 'openProject', folder: '/w/shop' },
    { type: 'forget', folder: '/w/shop' },
    { type: 'openProject' },
    { type: 'makeProject', name: 'garden' },
    { type: 'openProject', folder: '/w/dropped' },
  ]);
  assert.deepEqual(d.errors, []);
});

test('desk: a folder is opened only after the user said that they trust it', () => {
  const d = openDesk();
  d.said();
  const trust = { folder: '/w/x', name: 'x', path: '~/w/x', brings: ['1 hook', '3 commands', 'skills'] };
  d.state({ trust });
  d.state({ trust });
  assert.equal(d.all('dialog').length, 1);
  assert.match(d.text('dialog'), /trust the project “x”.*It is in ~\/w\/x\..*It has 1 hook, 3 commands and skills\./);
  // Enter must not say yes.
  assert.equal(d.document.activeElement.textContent, 'Don’t open');
  d.$('dialog').dispatchEvent(new d.window.Event('cancel', { cancelable: true }));
  assert.deepEqual(d.said(), [{ type: 'trust', folder: '/w/x', yes: false }]);
  // The app has not heard it yet.
  d.state({ trust });
  assert.equal(d.$('dialog'), null);
  d.state({});
  d.state({ trust });
  d.press('Trust and open');
  assert.deepEqual(d.said(), [{ type: 'trust', folder: '/w/x', yes: true }]);
  // Another one comes right after it, and is named as itself.
  d.state({ trust: { ...trust, folder: '/w/y', name: 'y' } });
  assert.match(d.text('dialog'), /trust the project “y”/);
  // It was settled in another way: that is no answer.
  d.state({});
  assert.deepEqual([d.$('dialog'), d.said()], [null, []]);
});

test('desk: the list has the chats by project, says what each does, and goes to the next one that waits', () => {
  const d = openDesk();
  const shop = projectOf('shop', { chats: [chat('c1', 'you'), chat('c2', 'live')], status: [{ name: 'runs', text: '1 workflow', tooltip: 'It works' }] });
  const blog = projectOf('blog', { chats: [chat('c1', 'done'), chat('c2', 'you')] });
  const front = { project: 'shop', page: 'c1' };
  d.state({ projects: [shop, blog], front, agents: AGENTS });
  d.said();
  assert.deepEqual(
    d.all('.chat').map((c) => [c.querySelector('.rowText').textContent, c.querySelector('.dot')?.getAttribute('aria-label') ?? '', c.querySelector('.row').getAttribute('aria-current')]),
    [
      ['Chat c1', 'Waits for you', 'page'],
      ['Chat c2', 'Works', null],
      ['Chat c1', 'Done', null],
      ['Chat c2', 'Waits for you', null],
    ],
  );
  assert.equal(d.text('.top .title'), 'Chat c1');
  // One frame for the page in front, and it stays loaded behind the next one.
  assert.deepEqual(
    d.all('iframe').map((f) => [f.src, f.closest('.tile').hidden]),
    [['antiphon://shop/c1', false]],
  );
  d.press('2 wait for you');
  d.press('1 workflow');
  d.press('New job in blog');
  assert.deepEqual(
    d.all('.menu .entry strong').map((x) => x.textContent),
    ['Chat with Claude', 'Chat with Codex', 'Workflow…', 'Schedule…', 'Saved chats…', 'Close project'],
  );
  d.press('Chat with Codex');
  assert.equal(d.$('.menu'), null);
  d.press('Inbox');
  assert.deepEqual(d.said(), [
    { type: 'front', project: 'blog', page: 'c2' },
    { type: 'status', project: 'shop', name: 'runs' },
    { type: 'newChat', project: 'blog', agent: 'codex' },
    { type: 'openTab', project: 'shop', tab: 'inbox' },
  ]);
  d.state({ projects: [shop, blog], front: { project: 'blog', page: 'c2' }, agents: AGENTS });
  assert.deepEqual(
    d.all('iframe').map((f) => [f.src.slice(-7), f.closest('.tile').hidden]),
    [
      ['shop/c1', true],
      ['blog/c2', false],
    ],
  );
  // A chat that is gone takes its page along.
  d.state({ projects: [blog], front: { project: 'blog', page: 'c2' }, agents: AGENTS });
  assert.equal(d.all('iframe').length, 1);
  assert.deepEqual(d.errors, []);
});

test('desk: a chat that works or waits stays, and so does its project', () => {
  const d = openDesk();
  const state = (more = {}) =>
    d.state({ projects: [projectOf('shop', { chats: [chat('c1', 'you'), chat('c2', 'live'), chat('c3')], ...more })], front: { project: 'shop', page: 'c3' }, agents: AGENTS });
  state();
  d.said();
  for (const c of ['Close Chat c1', 'Close Chat c2']) d.press(c);
  d.press('New job in shop');
  d.press('Close project');
  assert.deepEqual([d.said(), d.all('.toast').length], [[], 3]);
  d.press('Close Chat c3');
  state({ chats: [chat('c3')] });
  d.press('New job in shop');
  d.press('Close project');
  // Workflows would be suspended, so it asks first.
  state({ chats: [], status: [{ name: 'runs', text: '1 workflow works', tooltip: '' }] });
  d.press('New job in shop');
  d.press('Close project');
  assert.match(d.text('dialog'), /1 workflow works\. What works there is suspended/);
  assert.equal(d.sent.length, 2);
  [...d.all('dialog button')].find((b) => b.textContent === 'Close project').click();
  assert.deepEqual(d.said(), [
    { type: 'closeChat', project: 'shop', page: 'c3' },
    { type: 'closeProject', project: 'shop' },
    { type: 'closeProject', project: 'shop' },
  ]);
});

test('desk: the menu bar of the Mac works for what is in front', () => {
  const d = openDesk();
  const menu = (does: string) => (d.hear({ type: 'menu', does } as never), d.said());
  d.said();
  assert.deepEqual(menu('closeChat'), [{ type: 'closeWindow' }]);
  assert.deepEqual([menu('newChat'), !!d.$('dialog')], [[], true], 'without a project, a new one is made first');
  d.press('Cancel');
  const chats = [chat('c1'), chat('c2')];
  const at = (page: string) => (d.state({ projects: [projectOf('shop', { chats })], front: { project: 'shop', page } }), d.said());
  at('c2');
  assert.deepEqual(['nextChat', 'previousChat', 'closeChat', 'newChat', 'savedChats', 'waiting'].flatMap(menu), [
    { type: 'front', project: 'shop', page: 'c1' },
    { type: 'front', project: 'shop', page: 'c1' },
    { type: 'closeChat', project: 'shop', page: 'c2' },
    { type: 'newChat', project: 'shop' },
    { type: 'savedChats', project: 'shop' },
  ]);
});

test('desk: what is heard and seen shows in every layout, and the menu bar stops it wherever it is', () => {
  const d = openDesk();
  const menu = (does: string) => (d.hear({ type: 'menu', does } as never), d.said());
  const status = (name: DeskStatus['name'], text: string) => ({ name, text, tooltip: text });
  const at = (layout: string, on: DeskStatus[], page = 'c1') =>
    d.state({ layout, projects: [projectOf('shop', { chats: [chat('c1')] }), projectOf('blog', { chats: [chat('c2')], status: on })], front: { project: 'shop', page } } as never);
  at('side', []);
  d.said();
  assert.deepEqual(['talk', 'shareScreen', 'screenshot', 'commentOnScreen'].flatMap(menu), [
    { type: 'voice', project: 'shop', does: 'start' },
    { type: 'voice', project: 'shop', does: 'shareScreen' },
    { type: 'voice', project: 'shop', does: 'screenshot' },
    { type: 'voice', project: 'shop', does: 'commentOnScreen' },
  ]);
  assert.deepEqual([menu('toggleMute'), menu('stopSharing')], [[], []]);
  for (const layout of ['side', 'tabs', 'wall', 'read']) {
    at(layout, [status('voice', 'Listening'), status('sharing', 'Copilot can see your screen')]);
    assert.deepEqual([d.$('.top .pill.voice')?.textContent, d.$('.top .pill.sharing')?.textContent], ['Listening in blog', 'Copilot can see your screen for blog'], layout);
  }
  d.said();
  assert.deepEqual(['talk', 'toggleMute', 'stopSharing'].flatMap(menu), [
    { type: 'voice', project: 'blog', does: 'stop' },
    { type: 'voice', project: 'blog', does: 'toggleMute' },
    { type: 'voice', project: 'blog', does: 'stopSharing' },
  ]);
  d.$('.top .pill.voice')!.click();
  assert.deepEqual(d.said(), [{ type: 'status', project: 'blog', name: 'voice' }]);
});

test('desk: a new version has a sign in every layout, which starts the app again', () => {
  const d = openDesk();
  const spoken = () =>
    d
      .all('.onlyHeard')
      .map((e: any) => e.textContent)
      .filter(Boolean);
  for (const projects of [[], [projectOf('shop', { chats: [chat('c1')] })]])
    for (const layout of ['side', 'tabs', 'wall', 'read'] as const) {
      d.state({ layout, projects });
      assert.equal(d.$('.top .pill.update'), null, layout);
      assert.deepEqual(spoken(), []);
      d.state({ layout, projects, update: '0.2.0' });
      d.said();
      const sign = d.$('.top .pill.update');
      assert.equal(sign.textContent, 'Restart to update', layout);
      assert.match(sign.getAttribute('aria-label'), /^Restart to update .*0\.2\.0/);
      assert.deepEqual(spoken(), ['Antiphon 0.2.0 is ready. Restart to update.']);
      sign.click();
      assert.deepEqual(d.said(), [{ type: 'update' }], layout);
    }
});

function asking() {
  const d = openDesk();
  d.state({ projects: [projectOf('p')] });
  d.said();
  let id = 0;
  return { d, ask: (question: Question) => d.hear({ type: 'question', project: 'p', id: ++id, question }), answers: () => d.said().map((c: any) => ('answer' in c ? c.answer : c)) };
}

test('desk: questions of an engine are answered once, one dialog at a time', () => {
  const { d, ask, answers } = asking();
  ask({ kind: 'ask', tone: 'warning', text: 'Delete it?', detail: 'It is gone then.', actions: ['Delete'] });
  ask({ kind: 'text', title: 'Name', value: 'old' });
  assert.equal(d.all('dialog').length, 1);
  assert.equal(d.document.activeElement.textContent, 'Cancel', 'Enter must not delete');
  d.press('Delete');
  assert.equal(d.$('dialog input').value, 'old');
  d.type('dialog input', 'new');
  d.$('dialog form').dispatchEvent(new d.window.Event('submit', { cancelable: true }));
  assert.deepEqual(answers(), ['Delete', 'new']);
  ask({ kind: 'text', title: 'Name', value: 'old' });
  d.$('dialog').dispatchEvent(new d.window.Event('cancel', { cancelable: true }));
  assert.deepEqual(d.said(), [{ type: 'answer', project: 'p', id: 3, answer: undefined }]);
  // The engine no longer needs an answer.
  ask({ kind: 'ask', tone: 'info', text: 'Still?', actions: ['Yes'] });
  d.hear({ type: 'questionGone', project: 'p', id: 4 });
  assert.deepEqual([d.all('dialog').length, d.said()], [0, []]);
  // Nor does one whose project was closed.
  ask({ kind: 'tell', tone: 'info', text: 'Hi', actions: ['Open'] });
  d.state({});
  assert.deepEqual([d.all('.toast').length, d.said()], [0, []]);
});

test('desk: a question says which project it is from, and what holds up a workflow is counted and found', () => {
  const d = openDesk();
  const projects = [projectOf('shop'), projectOf('blog', { asks: 1 })];
  d.state({ projects, front: { project: 'shop' } });
  d.hear({ type: 'question', project: 'blog', id: 1, question: { kind: 'tell', tone: 'warning', text: 'May it run “ls”?', waits: true, actions: ['Allow', 'Deny'] } });
  d.hear({ type: 'question', project: 'blog', id: 2, question: { kind: 'ask', tone: 'info', text: 'Delete it?', actions: ['Delete'] } });
  assert.match(d.text('.toast'), /^blogMay it run/);
  assert.match(d.text('dialog'), /^blogDelete it/);
  d.press('Cancel');
  d.press('1 waits for you');
  assert.equal(d.document.activeElement.textContent, 'Allow');
  d.said();
  // With only one project, everything is from there.
  d.state({ projects: [projectOf('blog')], front: { project: 'blog' } });
  d.hear({ type: 'question', project: 'blog', id: 3, question: { kind: 'tell', tone: 'info', text: 'Done', actions: ['Open'] } });
  assert.match(d.all('.toast').at(-1).textContent, /^Done/);
});

test('desk: it takes from a page in a frame only what that page may say', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] })], front: { project: 'shop', page: 'c1' } });
  d.said();
  const say = (data: object, source: unknown) => d.window.dispatchEvent(new d.window.MessageEvent('message', { data, source }));
  const page = d.$('iframe').contentWindow;
  say({ type: 'stop' }, page);
  say({ openLink: 'https://example.com/' }, page);
  say({ type: 'stop' }, d.window);
  assert.deepEqual(d.said(), [
    { type: 'page', project: 'shop', page: 'c1', command: { type: 'stop' } },
    { type: 'openLink', url: 'https://example.com/' },
  ]);
});

test('desk: a secret is hidden, and can only be sent once nothing is wrong with it', () => {
  const { d, ask, answers } = asking();
  ask({ kind: 'secret', title: 'Token', prompt: 'Paste it', placeHolder: 'xoxb-…' });
  assert.equal(d.$('dialog input').type, 'password');
  d.hear({ type: 'wrong', project: 'p', id: 1, text: 'It begins with xoxb-' });
  d.type('dialog input', 'abc');
  assert.ok(d.button('OK').disabled);
  assert.equal(d.text('dialog .problem'), 'It begins with xoxb-');
  d.hear({ type: 'wrong', project: 'p', id: 1 });
  d.$('dialog form').dispatchEvent(new d.window.Event('submit', { cancelable: true }));
  assert.deepEqual(answers(), [{ type: 'at', project: 'p', id: 1, typed: '' }, { type: 'at', project: 'p', id: 1, typed: 'abc' }, 'abc']);
});

test('desk: a list can be searched, walked with the keys, and has buttons', () => {
  const { d, ask, answers } = asking();
  const lines = [
    { label: 'Today', heading: true },
    { label: 'Fix the cart', description: '$(clock) 2 hours ago', buttons: [{ id: 'delete', icon: 'trash', tooltip: 'Delete it' }] },
    { label: 'Older', heading: true },
    { label: 'Dark mode', detail: 'In the blog' },
    { label: 'Cart again' },
  ];
  const pick = (more = {}) => ask({ kind: 'pick', title: 'Chats', lines, follows: true, ...more });
  const active = () => d.text('.pickList .active strong');
  pick();
  assert.deepEqual([active(), d.text('.pickList .dim:not(h3)')], ['Fix the cart', '2 hours ago']);
  d.key('dialog input', 'ArrowDown');
  assert.equal(active(), 'Dark mode');
  d.key('dialog input', 'ArrowUp');
  d.key('dialog input', 'ArrowUp');
  assert.equal(active(), 'Cart again', 'it goes round, over the headings');
  d.type('dialog input', 'cart fix');
  assert.deepEqual(
    d.all('.pickList :is(strong, h3)').map((x) => x.textContent),
    ['Today', 'Fix the cart'],
  );
  d.key('dialog input', 'Enter');
  assert.deepEqual(answers(), [...[3, 1, 4, 1].map((line) => ({ type: 'at', project: 'p', id: 1, line })), { line: 1 }]);
  pick({ matchOnDetail: true });
  d.press('Delete it');
  assert.deepEqual(answers(), [{ line: 1, button: 'delete' }]);
  pick({ active: null });
  assert.equal(active(), '');
  d.key('dialog input', 'Enter');
  assert.deepEqual(answers(), [], 'none is chosen yet');
  d.type('dialog input', 'nothing like this');
  assert.equal(d.text('.pickList'), 'Nothing fits.');
  d.press('Cancel');
  answers();
  pick({ many: true, follows: false });
  d.all('.pickList .entry')[2].click();
  d.all('.pickList .entry')[0].click();
  d.press('OK');
  assert.deepEqual(answers(), [[1, 4]]);
});

test('desk: changes stand next to their chat, and are accepted there', () => {
  const d = openDesk();
  const state = (page: string) => d.state({ projects: [projectOf('shop', { chats: [chat('c1', 'you'), chat('c2')] })], front: { project: 'shop', page } });
  state('c1');
  const rows = [
    { kind: 'same' as const, n: 1, text: 'a' },
    { kind: 'gone' as const, n: 2, text: '<b>' },
    { kind: 'added' as const, n: 2, text: 'c' },
  ];
  d.hear({ type: 'changes', project: 'shop', page: 'c1', changes: { title: 'A change', proposal: 7, files: [{ file: '/w/shop/a.ts', shown: 'a.ts', isNew: false, isGone: false, rows }] } });
  assert.deepEqual(
    d.all('.diffLines > div').map((r) => r.textContent),
    ['1 a', '2−<b>', '2+c'],
  );
  state('c2');
  assert.equal(d.$('.beside').hidden, true);
  state('c1');
  d.said();
  d.press('Accept');
  d.press('Reject');
  d.press('Open');
  assert.deepEqual(d.said().slice(0, 2), [
    { type: 'review', project: 'shop', proposal: 7, yes: true },
    { type: 'review', project: 'shop', proposal: 7, yes: false },
  ]);
  d.hear({ type: 'changesGone', project: 'shop', proposal: 7 });
  assert.equal(d.$('.changes'), null);
  assert.deepEqual(d.errors, []);
});

test('desk: the changes of each worktree are next to the chat, by the workflow that works in it', () => {
  for (const layout of ['side', 'tabs', 'wall', 'read'] as const) {
    const d = openDesk();
    const shop = projectOf('shop', { chats: [chat('c1')] });
    const front = { project: 'shop', page: 'c1' };
    d.state({ layout, projects: [shop], front });
    const about = () => d.said().filter((c) => c.type === 'worktree' || c.type === 'mergeWorktree');
    const seen = () => d.$('.beside:not([hidden]) > aside:not([hidden])');
    d.hear({ type: 'menu', does: 'changes' });
    assert.deepEqual(about(), [{ type: 'worktree', project: 'shop', open: true }], layout);
    const trees = [
      { root: '/w/shop', isProject: true as const, branch: 'develop' },
      { root: '/c/shop-1', branch: 'fix/cart', run: { workflow: '/fix-bug', title: 'The <b>cart', state: 'working' as const } },
      { root: '/c/shop-2', commit: 'abc1234', run: { workflow: '/ship', title: 'Search', state: 'done' as const } },
      { root: '/w/mine', branch: 'try' },
    ];
    const file = (root: string, shown: string, text = 'x') => ({ file: `${root}/${shown}`, shown, isNew: false, isGone: false, rows: [{ kind: 'added' as const, n: 1, text }] });
    d.hear({ type: 'worktree', project: 'shop', view: { trees, from: 'commit', files: [], more: 0 } });
    assert.match(seen().textContent, /Not committed yet.*Nothing is different/);
    assert.deepEqual(
      d.all('.whose option').map((o) => o.textContent),
      ['Project folder (develop)', '/fix-bug: The <b>cart · works', '/ship: Search · done', 'try'],
    );
    const choose = (value: string) => {
      d.$('.whose select').value = value;
      d.$('.whose select').dispatchEvent(new d.window.Event('change'));
    };
    choose('//c/shop-1');
    assert.deepEqual(about(), [{ type: 'worktree', project: 'shop', open: true, root: '/c/shop-1' }]);
    // An answer about the one before comes late.
    d.hear({ type: 'worktree', project: 'shop', view: { trees, from: 'commit', files: [file('/w/shop', 'late')], more: 0 } });
    assert.doesNotMatch(seen().textContent, /late/);
    const view = {
      trees,
      root: '/c/shop-1',
      from: 'run' as const,
      files: [file('/c/shop-1', 'a.ts'), file('/c/shop-1', 'b.ts')],
      more: 2,
      merge: { into: 'develop', why: 'The workflow still works on it' },
    };
    d.hear({ type: 'worktree', project: 'shop', view });
    assert.match(seen().textContent, /What this workflow changed.*On the branch fix\/cart, in shop-1.*still works on it\..*a\.ts.*b\.ts.*2 more files/);
    assert.ok(d.button('Merge into develop…').disabled);
    // What the user folded stays so, and what is the same isn't drawn again.
    const [a, b] = d.all('.changes:not([hidden]) details');
    a.open = false;
    d.hear({ type: 'worktree', project: 'shop', view: { ...view, files: [file('/c/shop-1', 'a.ts', 'y'), file('/c/shop-1', 'b.ts')], more: 0, merge: { into: 'develop' } } });
    const now = d.all('.changes:not([hidden]) details');
    assert.deepEqual([now[0] === a, now[0].open, now[1] === b, now.length], [false, false, true, 2]);
    d.press('Merge into develop…');
    assert.deepEqual(about(), [{ type: 'mergeWorktree', project: 'shop', root: '/c/shop-1' }]);

    // An edit that waits for an answer goes in front, and the user can go back and forth.
    d.hear({ type: 'changes', project: 'shop', page: 'c1', changes: { title: 'A change', proposal: 7, files: [] } });
    assert.match(seen().textContent, /A change.*Accept/);
    assert.equal(d.$('.whose select').value, 'chat');
    choose('//c/shop-1');
    assert.match(seen().textContent, /What this workflow changed|Looking/);
    d.$('[data-name="beside files"]').click();
    assert.deepEqual(about().at(-1), { type: 'worktree', project: 'shop', open: false });
    d.$('[data-name="beside changes"]').click();
    assert.deepEqual([d.$('.whose select').value, about()], ['//c/shop-1', [{ type: 'worktree', project: 'shop', open: true, root: '/c/shop-1' }]]);
    choose('chat');
    assert.match(seen().textContent, /A change/);
    d.hear({ type: 'menu', does: 'changes' });
    assert.ok(d.$('.beside').hidden, layout);
    assert.deepEqual(about().at(-1), { type: 'worktree', project: 'shop', open: false });
    // Its engine ends, and the next one is asked again.
    d.hear({ type: 'changesGone', project: 'shop', proposal: 7 });
    d.hear({ type: 'menu', does: 'changes' });
    d.state({ layout, projects: [{ ...shop, state: 'ended' }], front });
    d.said();
    d.state({ layout, projects: [shop], front });
    d.hear({ type: 'menu', does: 'changes' });
    assert.deepEqual(about(), [{ type: 'worktree', project: 'shop', open: true }]);
    assert.deepEqual(d.errors, [], layout);
  }
});

const FILES = { names: ['readme.md', 'src/a10.ts', 'src/a9.ts', 'src/deep/ä b.ts', 'Makefile'], more: false };
const rowsOf = (d: ReturnType<typeof openDesk>) => d.all('.fileList .row').map((r) => r.querySelector('.rowText').textContent);

test('desk: the files of a project are next to its chats in every layout, once the user wants them', () => {
  const d = openDesk();
  for (const layout of ['side', 'tabs', 'read', 'wall'] as const) {
    d.state({ layout, projects: [projectOf('shop', { chats: [chat('c1'), chat('c2')] }), projectOf('blog', { chats: [chat('c1')] })], front: { project: 'shop', page: 'c1' } });
    assert.equal(d.$('.files'), null, layout);
    d.said();
    d.press('Side panel');
    assert.deepEqual(
      d.said().filter((c) => c.type !== 'loadNotes'),
      [{ type: 'files', project: 'shop', open: true }],
    );
    assert.equal(d.document.activeElement, d.$('.findFile input'), layout);
    // On the wall, the chat gets the room first.
    assert.equal(d.all('.tile:not([hidden])').length, 1, layout);
    d.hear({ type: 'files', project: 'shop', files: FILES });
    assert.deepEqual(rowsOf(d), ['src', 'Makefile', 'readme.md']);
    d.press('Side panel');
    assert.deepEqual(d.said(), [{ type: 'files', project: 'shop', open: false }]);
    assert.equal(d.$('.files'), null);
    if (layout === 'wall') d.press('All chats');
  }
  assert.deepEqual(d.errors, []);
});

test('desk: folders open and close, with the mouse or the arrows, and stay open when a file comes', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] })], front: { project: 'shop', page: 'c1' } });
  d.press('Files');
  d.hear({ type: 'files', project: 'shop', files: FILES });
  d.button('src').click();
  assert.deepEqual(rowsOf(d), ['src', 'deep', 'a9.ts', 'a10.ts', 'Makefile', 'readme.md']);
  const active = () => d.document.activeElement.dataset.path;
  const press = (key: string) => d.document.activeElement.dispatchEvent(new d.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  d.$('.fileList .row').focus();
  press('ArrowDown');
  assert.equal(active(), 'src/deep');
  press('ArrowRight');
  assert.deepEqual([active(), rowsOf(d)[2]], ['src/deep', 'ä b.ts']);
  press('ArrowRight');
  assert.equal(active(), 'src/deep/ä b.ts');
  // A file comes while the user is on another one.
  d.hear({ type: 'files', project: 'shop', files: { ...FILES, names: [...FILES.names, 'src/a1.ts'] } });
  assert.equal(active(), 'src/deep/ä b.ts');
  assert.ok(rowsOf(d).includes('a1.ts'));
  // The Tab key stops once in the list.
  assert.deepEqual(
    d.all('.fileList [tabindex="0"]').map((r) => r.dataset.path),
    ['src/deep/ä b.ts'],
  );
  press('End');
  assert.equal(active(), 'readme.md');
  press('Home');
  assert.equal(active(), 'src');
  d.$('[data-path="src/deep/ä b.ts"]').focus();
  press('ArrowLeft');
  press('ArrowLeft');
  assert.deepEqual([active(), rowsOf(d).includes('ä b.ts')], ['src/deep', false]);
  assert.equal(d.$('[data-path="src/deep"]').getAttribute('aria-expanded'), 'false');
  // The user goes to a chat of another project and back.
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] }), projectOf('blog', { chats: [chat('c1')] })], front: { project: 'blog', page: 'c1' } });
  assert.equal(d.$('.beside').hidden, true);
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] }), projectOf('blog', { chats: [chat('c1')] })], front: { project: 'shop', page: 'c1' } });
  assert.equal(d.$('.beside').hidden, false);
  assert.ok(rowsOf(d).includes('a1.ts'));
  assert.deepEqual(d.errors, []);
});

test('desk: a file is found by its name, read in colors, and opened in the editor', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] })], front: { project: 'shop', page: 'c1' } });
  d.press('Files');
  d.hear({ type: 'files', project: 'shop', files: FILES });
  d.type('.findFile input', 'SRC a1');
  assert.deepEqual(rowsOf(d), ['a10.ts']);
  d.type('.findFile input', 'nothing');
  assert.match(d.text('.fileList'), /No file has this/);
  d.type('.findFile input', '.ts');
  assert.deepEqual(rowsOf(d), ['a9.ts', 'a10.ts', 'ä b.ts']);
  d.said();
  // This one ends a word in Chinese or Japanese.
  d.key('.findFile input', 'Enter', { isComposing: true });
  assert.deepEqual(d.said(), []);
  d.key('.findFile input', 'Enter');
  assert.deepEqual(d.said(), [{ type: 'readFile', project: 'shop', file: 'src/a9.ts' }]);
  assert.match(d.text('.files'), /Reading…/);
  assert.equal(d.document.activeElement, d.button('Back to the list'), 'the cursor goes along');
  // The answer about another file comes too late.
  d.hear({ type: 'file', project: 'shop', file: { file: 'Makefile', kind: 'text', text: 'late' } });
  assert.doesNotMatch(d.text('.files'), /late/);
  d.hear({ type: 'file', project: 'shop', file: { file: 'src/a9.ts', kind: 'text', text: 'const a = "<img src=x>";\n// b\n' } });
  assert.equal(d.text('.fileText .lines'), 'const a = "<img src=x>";\n// b');
  assert.equal(d.text('.fileText .n'), '1\n2');
  assert.equal(d.$('.fileText img'), null);
  assert.equal(d.text('.fileText .hljs-keyword'), 'const');
  // It changes while it is open, and the user has selected something in it.
  d.$('.fileText').focus();
  const range = d.document.createRange();
  range.setStart(d.$('.fileText .hljs-keyword').firstChild, 1);
  range.setEnd(d.$('.fileText .lines').childNodes[1], 3);
  const selection = d.document.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  d.hear({ type: 'file', project: 'shop', file: { file: 'src/a9.ts', kind: 'text', text: 'const a = 2;' } });
  assert.equal(d.text('.fileText .lines'), 'const a = 2;');
  assert.deepEqual([selection.toString(), d.document.activeElement], ['onst a ', d.$('.fileText')]);
  d.hear({ type: 'file', project: 'shop', file: { file: 'src/a9.ts', kind: 'text', text: 'new' } });
  assert.equal(d.text('.fileText .lines'), 'new');
  // Colors would take too long for these, and hold up the window.
  for (const text of [`const a = "${'x'.repeat(5000)}";`, 'const a = 1;\n'.repeat(20_000)]) {
    d.hear({ type: 'file', project: 'shop', file: { file: 'src/a9.ts', kind: 'text', text } });
    assert.equal(d.$('.fileText .hljs-keyword'), null);
  }
  d.said();
  d.press('Open in your editor');
  assert.deepEqual(d.said(), [{ type: 'openFile', project: 'shop', file: 'src/a9.ts' }]);
  d.press('Back to the list');
  assert.deepEqual(d.said(), [
    { type: 'readFile', project: 'shop' },
    { type: 'looksAt', project: 'shop' },
  ]);
  assert.equal(d.document.activeElement.dataset.path, 'src/a9.ts');
  assert.deepEqual(d.errors, []);
});

test('desk: a file that the user doesn’t see stays out of the chat, also when it changes or comes late', () => {
  for (const isLate of [false, true]) {
    for (const how of ['another tab', 'another project']) {
      const d = openDesk();
      const projects = [projectOf('shop', { chats: [chat('c1')] }), projectOf('blog')];
      d.state({ projects, front: { project: 'shop', page: 'c1' } });
      d.press('Files');
      d.hear({ type: 'files', project: 'shop', files: FILES });
      const comes = (data: string) => d.hear({ type: 'file', project: 'shop', file: { file: 'a.png', kind: 'picture', type: 'image/png', data } });
      d.hear({ type: 'showFile', project: 'shop', file: 'a.png' });
      if (!isLate) comes('AAAA');
      if (how === 'another tab') d.press('Page');
      else d.state({ projects, front: { project: 'blog', page: 'hub' } });
      d.said();
      comes('BBBB');
      assert.deepEqual(
        d.said().filter((c) => c.type === 'looksAt'),
        [],
        `${how}, late: ${isLate}`,
      );
      if (how === 'another tab') d.press('Files');
      else d.state({ projects, front: { project: 'shop', page: 'c1' } });
      assert.deepEqual(
        d.said().flatMap((c) => (c.type === 'looksAt' ? [c.at] : [])),
        [{ file: 'a.png' }],
        'they see it again',
      );
    }
  }
});

test('desk: the chat hears which file the user sees, and what they selected in it', async () => {
  const d = openDesk();
  const shop = projectOf('shop', { chats: [chat('c1')] });
  d.state({ projects: [shop, projectOf('blog')], front: { project: 'shop', page: 'c1' } });
  d.press('Files');
  d.hear({ type: 'files', project: 'shop', files: FILES });
  const looks = () => d.said().flatMap((c) => (c.type === 'looksAt' ? [c.at] : []));
  const open = (file: string, text: string) => {
    d.hear({ type: 'showFile', project: 'shop', file });
    d.hear({ type: 'file', project: 'shop', file: { file, kind: 'text', text } });
  };
  const selection = d.document.getSelection();
  const select = async (from: [Node, number], to: [Node, number]) => {
    selection.setBaseAndExtent(...from, ...to);
    // The page waits until the user has stopped for a moment, and then says it once.
    let all: ReturnType<typeof looks> = [];
    await until(() => (all = looks()).length, 'what is selected');
    return all;
  };
  assert.deepEqual(looks(), [], 'the list is no file');
  open('src/a9.ts', 'let one;\nlet two;\nlet three;\n');
  assert.deepEqual(looks(), [{ file: 'src/a9.ts' }]);
  const all = d.$('.fileText .lines');
  const words = [...all.querySelectorAll('.hljs-keyword')].map((k: any) => k.firstChild);
  // From the middle of the first line to the start of the third, which isn't meant.
  assert.deepEqual(await select([words[0], 1], [words[2], 0]), [{ file: 'src/a9.ts', selected: { lines: [1, 2], text: 'et one;\nlet two;\n' } }]);
  assert.deepEqual(await select([words[1], 0], [words[1], 3]), [{ file: 'src/a9.ts', selected: { lines: [2, 2], text: 'let' } }]);
  // Pulled beyond the end, and begun in the numbers.
  assert.deepEqual(await select([d.$('.fileText .n'), 0], [d.$('.fileText'), 3]), [{ file: 'src/a9.ts', selected: { lines: [1, 3], text: 'let one;\nlet two;\nlet three;' } }]);
  assert.deepEqual(await select([d.$('.fileText .n').firstChild, 0], [d.$('.fileText .n').firstChild, 2]), [{ file: 'src/a9.ts' }], 'the numbers are no part of it');
  // It is behind another tab, and then behind another project.
  await select([words[1], 0], [words[1], 3]);
  d.press('Page');
  assert.deepEqual(looks(), [undefined]);
  d.press('Files');
  assert.deepEqual(
    looks().map((at) => at?.file),
    ['src/a9.ts'],
  );
  d.state({ projects: [shop, projectOf('blog')], front: { project: 'blog', page: 'hub' } });
  assert.deepEqual(looks(), [undefined]);
  d.state({ projects: [shop, projectOf('blog')], front: { project: 'shop', page: 'c1' } });
  looks();
  // A page has no lines of the file, and an agent needs no more than this.
  open('readme.md', '# Shop\n\nThe *best* one');
  assert.deepEqual(looks(), [{ file: 'readme.md' }]);
  assert.deepEqual(await select([d.$('.filePage em').firstChild, 0], [d.$('.filePage em').firstChild, 4]), [{ file: 'readme.md', selected: { text: 'best' } }]);
  open('long.txt', 'x'.repeat(50_000));
  looks();
  const [long] = await select([d.$('.fileText .lines').firstChild, 0], [d.$('.fileText .lines').firstChild, 50_000]);
  assert.deepEqual([long!.selected!.text.length, long!.selected!.lines], [20_001, [1, 1]]);
  // A picture is a file too, and one that is gone is none.
  d.hear({ type: 'showFile', project: 'shop', file: 'a.png' });
  d.hear({ type: 'file', project: 'shop', file: { file: 'a.png', kind: 'picture', type: 'image/png', data: '' } });
  d.hear({ type: 'file', project: 'shop', file: { file: 'a.png', kind: 'none', why: 'gone' } });
  assert.deepEqual(looks(), [{ file: 'a.png' }, undefined]);
  assert.deepEqual(d.errors, []);
});

test('desk: a file that was pressed in a chat opens at its line, also beside the changes and from the wall', () => {
  const d = openDesk();
  const chats = [chat('c1'), chat('c2')];
  d.state({ layout: 'wall', projects: [projectOf('shop', { chats })], front: { project: 'shop', page: 'c1' } });
  d.hear({ type: 'showFile', project: 'shop', file: 'src/a9.ts', line: 2 });
  assert.deepEqual(d.said().slice(-2), [
    { type: 'files', project: 'shop', open: true },
    { type: 'readFile', project: 'shop', file: 'src/a9.ts' },
  ]);
  d.hear({ type: 'file', project: 'shop', file: { file: 'src/a9.ts', kind: 'text', text: 'a\nb\nc' } });
  assert.match(d.$('.fileText .mark').style.top, /1 \* var\(--row\)/);
  assert.notEqual(d.document.activeElement, d.button('Back to the list'), 'the cursor stays in the chat');
  // It is gone for a moment, as some programs do it when they save.
  d.hear({ type: 'file', project: 'shop', file: { file: 'src/a9.ts', kind: 'none', why: 'gone' } });
  d.hear({ type: 'file', project: 'shop', file: { file: 'src/a9.ts', kind: 'text', text: 'a\nb\nc' } });
  assert.match(d.$('.fileText .mark').style.top, /1 \* var\(--row\)/);
  const rows = [{ kind: 'added' as const, n: 1, text: 'x' }];
  d.hear({ type: 'changes', project: 'shop', page: 'c1', changes: { title: 'A change', files: [{ file: '/w/a', shown: 'a', isNew: false, isGone: false, rows }] } });
  const seen = (what: string) => !!d.$(`.beside:not([hidden]) > ${what}:not([hidden])`);
  assert.deepEqual([seen('.changes'), seen('.files')], [true, false]);
  d.$('.besideTabs button').click();
  assert.deepEqual([seen('.changes'), seen('.files')], [false, true]);
  // What another project changes is no reason to show the old changes here.
  const { projects } = { projects: [projectOf('shop', { chats }), projectOf('blog', { chats })] };
  d.state({ layout: 'side', projects, front: { project: 'shop', page: 'c1' } });
  d.hear({ type: 'changes', project: 'blog', page: 'c1', changes: { title: 'Another', files: [] } });
  assert.deepEqual([seen('.changes'), seen('.files')], [false, true]);
  d.state({ layout: 'side', projects, front: { project: 'blog', page: 'c1' } });
  assert.match(d.text('.beside > aside:not([hidden])'), /Another/);
  d.state({ layout: 'side', projects, front: { project: 'shop', page: 'c1' } });
  d.$('[data-name="beside changes"]').click();
  d.press('Close the changes');
  assert.deepEqual([seen('.files'), seen('.besideTabs')], [true, true]);
  assert.equal(d.all('.besideTabs button:not([hidden])').length, 3);
  // What can't be shown says why.
  d.hear({ type: 'showFile', project: 'shop', file: 'x.bin' });
  d.hear({ type: 'file', project: 'shop', file: { file: 'x.bin', kind: 'none', why: 'This file is not text.' } });
  assert.match(d.text('.fileNone'), /not text/);
  d.hear({ type: 'showFile', project: 'shop', file: 'a.svg' });
  d.hear({ type: 'file', project: 'shop', file: { file: 'a.svg', kind: 'picture', type: 'image/svg+xml', data: 'PHN2Zy8+' } });
  assert.equal(d.$('.filePicture img').src, 'data:image/svg+xml;base64,PHN2Zy8+');
  // The program of the project ends, and with it all it had open.
  d.state({ layout: 'side', projects: [projectOf('shop', { state: 'ended', chats: [] })], front: { project: 'shop' } });
  assert.equal(d.$('.files'), null);
  assert.deepEqual(d.errors, []);
});

const README = `---
title: x
---
# The *shop*

<!-- for GitHub -->
<script>alert(1)</script>

Line<br>two <img src=x onerror=alert(1)> and [the plan](docs/plan.md#the-second-step), [here](#the-shop), [line](/src/a.ts#L3), [web](https://example.com/a?b), [out](../x.md), [bad](javascript:alert(1)), [odd](vscode://x), [seven](cart.ts:7), [whole](/home/me/work/shop/src/b.ts:12-14).

![A picture](docs/a%20b.png) ![Web](https://example.com/b.svg) ![In it](data:image/png;base64,AAAA) ![Odd](ftp://x/y.png)

- [ ] open
- [x] done

<!-- a note --> Hello **there**

<br>

| a | b |
|---|--:|
| 1 | 2 |

\`\`\`ts
const a = '<b>';
\`\`\`

## The second step
## The second step
`;

test('desk: a Markdown file is shown as it is meant to be seen, and nothing in it loads or runs', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] })], front: { project: 'shop', page: 'c1' } });
  d.hear({ type: 'showFile', project: 'shop', file: 'readme.md' });
  assert.equal(d.$('.asWhat').hidden, true, 'until it is there');
  d.said();
  d.hear({ type: 'file', project: 'shop', file: { file: 'readme.md', kind: 'text', text: README } });
  const page = d.$('.filePage');
  assert.equal(page.querySelector('.head').textContent, 'title: x');
  assert.equal(page.querySelector('h1 em').textContent, 'shop');
  assert.deepEqual([page.querySelector('script'), /for GitHub/.test(page.textContent), page.querySelectorAll('br').length], [null, false, 2]);
  assert.match(page.textContent, /<script>alert\(1\)<\/script>/);
  assert.match(page.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(page.querySelector('strong').textContent, 'there');
  assert.deepEqual([page.querySelector('[style]'), page.querySelector('td[data-side="right"]').textContent], [null, '2']);
  assert.equal(page.querySelector('pre .hljs-string').textContent, "'<b>'");
  assert.deepEqual(
    [...page.querySelectorAll('.task input')].map((i: any) => [i.checked, i.disabled]),
    [
      [false, true],
      [true, true],
    ],
  );
  assert.deepEqual(
    [...page.querySelectorAll('h2')].map((h: any) => h.dataset.part),
    ['the-second-step', 'the-second-step-1'],
  );
  // The pictures: one of the project, and one in the file. Of the others, only the words are left.
  assert.match(page.textContent, /Web +Odd/);
  assert.deepEqual(
    [...page.querySelectorAll('img')].map((i: any) => [i.alt, i.getAttribute('src'), i.dataset.picture]),
    [
      ['A picture', null, 'docs/a b.png'],
      ['In it', 'data:image/png;base64,AAAA', undefined],
    ],
  );
  const read = () => d.said().filter((c) => c.type !== 'looksAt');
  assert.deepEqual(read(), [{ type: 'readPicture', project: 'shop', file: 'docs/a b.png' }]);
  d.hear({ type: 'picture', project: 'shop', file: { file: 'docs/a b.png', kind: 'picture', type: 'image/png', data: 'BBBB' } });
  assert.equal(page.querySelector('img').src, 'data:image/png;base64,BBBB');
  // The links: none has an address of its own, and those that lead nowhere are only text.
  assert.deepEqual(
    [...page.querySelectorAll('a')].map((a: any) => [a.textContent, a.getAttribute('href')]),
    ['the plan', 'here', 'line', 'web', 'seven', 'whole'].map((text) => [text, '#']),
  );
  const press = (text: string) => [...d.$('.filePage').querySelectorAll('a, button')].find((a: any) => a.textContent === text).click();
  press('web');
  press('Web');
  // The middle button does the same, and the right one nothing.
  for (const button of [1, 2]) [...page.querySelectorAll('a')][3].dispatchEvent(new d.window.MouseEvent('auxclick', { button, bubbles: true, cancelable: true }));
  assert.deepEqual(d.said(), [
    { type: 'openLink', url: 'https://example.com/a?b' },
    { type: 'openLink', url: 'https://example.com/b.svg' },
    { type: 'openLink', url: 'https://example.com/a?b' },
  ]);
  press('the plan');
  assert.deepEqual(read(), [{ type: 'readFile', project: 'shop', file: 'docs/plan.md' }]);
  d.hear({ type: 'file', project: 'shop', file: { file: 'docs/plan.md', kind: 'text', text: '[up](../src/../readme.md) [folder](.)' } });
  press('up');
  assert.deepEqual(read(), [{ type: 'readFile', project: 'shop', file: 'readme.md' }]);
  d.press('Back to plan.md');
  d.press('Back to readme.md');
  d.said();
  d.hear({ type: 'file', project: 'shop', file: { file: 'readme.md', kind: 'text', text: README } });
  // The picture is there at once, and asked for again, because it may have changed.
  assert.equal(d.$('.filePage img').src, 'data:image/png;base64,BBBB');
  assert.deepEqual(read(), [{ type: 'readPicture', project: 'shop', file: 'docs/a b.png' }]);
  // On the same page, one can go back too, and a heading that isn't there leads nowhere.
  press('here');
  assert.deepEqual(read(), [{ type: 'readFile', project: 'shop', file: 'readme.md' }]);
  d.hear({ type: 'file', project: 'shop', file: { file: 'readme.md', kind: 'text', text: README.replace('#the-shop', '#nowhere') } });
  d.said();
  press('here');
  assert.deepEqual(d.said(), []);
  d.press('Back to readme.md');
  d.hear({ type: 'file', project: 'shop', file: { file: 'readme.md', kind: 'text', text: README } });
  for (const [text, file, line] of [
    ['seven', 'cart.ts', 7],
    ['whole', 'src/b.ts', 12],
  ] as const) {
    press(text);
    assert.equal((d.said().at(-1) as { file: string }).file, file);
    d.hear({ type: 'file', project: 'shop', file: { file, kind: 'text', text: '\n'.repeat(20) } });
    assert.match(d.$('.fileText .mark').style.top, new RegExp(`\\(${line - 1} \\*`));
    d.press('Back to readme.md');
    d.hear({ type: 'file', project: 'shop', file: { file: 'readme.md', kind: 'text', text: README } });
  }
  // One that leads to a line shows the code.
  press('line');
  assert.deepEqual(d.said().at(-1), { type: 'readFile', project: 'shop', file: 'src/a.ts' });
  d.hear({ type: 'file', project: 'shop', file: { file: 'src/a.ts', kind: 'text', text: 'a\nb\nc\nd' } });
  assert.match(d.$('.fileText .mark').style.top, /2 \*/);
  // From far away, the list is one step.
  assert.ok(d.$('.back[aria-label="Back to readme.md"]'));
  d.press('Back to the list');
  assert.ok(d.$('.fileList'));
  // What comes now is too late, and isn't kept.
  d.hear({ type: 'picture', project: 'shop', file: { file: 'docs/a b.png', kind: 'picture', type: 'image/png', data: 'CCCC' } });
  d.hear({ type: 'showFile', project: 'shop', file: 'readme.md' });
  d.hear({ type: 'file', project: 'shop', file: { file: 'readme.md', kind: 'text', text: README } });
  assert.equal(d.$('.filePage img').getAttribute('src'), null);
  // One that isn't there says so, until it is.
  d.hear({ type: 'picture', project: 'shop', file: { file: 'docs/a b.png', kind: 'none', why: 'It isn’t there.' } });
  assert.deepEqual([d.$('.filePage img').hidden, d.text('.noPicture')], [true, 'A picture: It isn’t there.']);
  d.hear({ type: 'picture', project: 'shop', file: { file: 'docs/a b.png', kind: 'picture', type: 'image/png', data: 'CCCC' } });
  assert.deepEqual([d.$('.filePage img').hidden, d.$('.noPicture')], [false, null]);
  assert.deepEqual(d.errors, []);
});

test('desk: a Markdown file that is hard to draw doesn’t hold up the window', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] })], front: { project: 'shop', page: 'c1' } });
  d.hear({ type: 'showFile', project: 'shop', file: 'a.md' });
  const say = (text: string) => {
    const began = Date.now();
    d.hear({ type: 'file', project: 'shop', file: { file: 'a.md', kind: 'text', text } });
    return Date.now() - began;
  };
  for (const text of ['<!--'.repeat(100_000), `x ${'<!--'.repeat(100_000)}`, `[x](${'/'.repeat(400_000)})`, `[x](a.b${':1'.repeat(200_000)})`, `![x](${'/'.repeat(400_000)})`])
    assert.ok(say(text) < 5000);
  const code = '\n```ts\nconst a = 1;\n```\n';
  // Only the code counts for the colors, and what is too long gets none.
  say(`![x](data:image/png;base64,${'A'.repeat(20_000)})\n${code}`);
  assert.equal(d.text('.filePage pre .hljs-keyword'), 'const');
  say(`\`\`\`ts\nconst a = '${'x'.repeat(5000)}';\n\`\`\`\n${code}`);
  assert.equal(d.all('.filePage pre .hljs-keyword').length, 1);
  assert.deepEqual(d.errors, []);
});

test('desk: the user switches between a Markdown page and its code, and it stays that way', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] })], front: { project: 'shop', page: 'c1' } });
  const say = (file: string, text: string) => d.hear({ type: 'file', project: 'shop', file: { file, kind: 'text', text } });
  const pressed = () => d.all('.asWhat button').map((b) => b.getAttribute('aria-pressed'));
  d.hear({ type: 'showFile', project: 'shop', file: 'a.md' });
  say('a.md', '# A');
  assert.deepEqual([d.text('.filePage h1'), pressed()], ['A', ['true', 'false']]);
  // It changes while the user reads it.
  d.$('.filePage').focus();
  say('a.md', '# B');
  assert.deepEqual([d.text('.filePage h1'), d.document.activeElement], ['B', d.$('.filePage')]);
  const selection = d.document.getSelection();
  selection.selectAllChildren(d.$('.filePage h1'));
  say('a.md', '# B\n\nmore');
  assert.equal(selection.toString(), 'B');
  say('a.md', '# B');
  d.press('Code');
  assert.deepEqual([d.text('.fileText .lines'), d.$('.filePage'), pressed()], ['# B', null, ['false', 'true']]);
  d.hear({ type: 'showFile', project: 'shop', file: 'b.md' });
  say('b.md', '# C');
  assert.equal(d.text('.fileText .lines'), '# C');
  d.press('Preview');
  // Who comes for a line sees that one, and can go to the page from there.
  d.hear({ type: 'showFile', project: 'shop', file: 'a.md', line: 1 });
  say('a.md', '# B');
  assert.deepEqual([!!d.$('.fileText .mark'), pressed()], [true, ['false', 'true']]);
  d.press('Preview');
  assert.equal(d.text('.filePage h1'), 'B');
  d.press('Code');
  assert.equal(d.$('.fileText .mark').hidden, false, 'the line is still marked');
  // Other files have no page, and neither has one that would hold up the window.
  d.hear({ type: 'showFile', project: 'shop', file: 'a.ts' });
  say('a.ts', 'x');
  assert.equal(d.$('.asWhat').hidden, true);
  d.hear({ type: 'showFile', project: 'shop', file: 'long.md' });
  say('long.md', '# x\n'.repeat(130_000));
  assert.ok(d.$('.fileText') && d.$('.asWhat').hidden);
  assert.deepEqual(d.errors, []);
});

test('preview: where a link in a file leads', () => {
  assert.equal(pathFrom('docs/a.md', '../b.md'), 'b.md');
  assert.equal(pathFrom('docs/a.md', './c%20d/./e.md'), 'docs/c d/e.md');
  assert.equal(pathFrom('docs/a.md', '/b.md'), 'b.md');
  assert.equal(pathFrom('docs/a.md', '100%.md'), 'docs/100%.md');
  for (const out of ['../../b.md', '..%2F..%2Fb.md', '/../b.md', '..']) assert.equal(pathFrom('docs/a.md', out), undefined, out);
});

test('desk: the running page of a project is next to its chats in every layout, and comes back where it was', () => {
  const d = openDesk();
  const shop = projectOf('shop', { chats: [chat('c1'), chat('c2')] });
  const front = { project: 'shop', page: 'c1' };
  const pageOf = () => d.$('.beside > .page');
  const isSeen = () => !!pageOf() && !pageOf().hidden && !d.$('.beside').hidden;
  for (const layout of ['side', 'tabs', 'read', 'wall'] as const) {
    d.state({ projects: [shop], front, layout });
    d.press('Side panel');
    d.$('[data-name="beside page"]').click();
    assert.ok(isSeen(), layout);
    assert.equal(d.window.document.activeElement, d.$('.pageAddress input'));
    d.press('Close the page');
    assert.equal(pageOf(), null, layout);
    assert.ok(d.$('.beside').hidden, layout);
    assert.equal(d.document.activeElement, d.button('Side panel'));
  }
  d.said();

  d.state({ projects: [shop], front, layout: 'side' });
  d.hear({ type: 'menu', does: 'page' });
  const go = (address: string) => {
    d.type('.pageAddress input', address);
    d.$('.pageAddress').dispatchEvent(new d.window.Event('submit', { cancelable: true }));
  };
  go('example.com');
  assert.match(d.text('.fileNone'), /Only pages of this computer/);
  d.$('.pageAddress input').blur();
  assert.match(d.text('.fileNone'), /Start the server/);
  go('3000/cart');
  const opened = d.said().find((c) => c.type === 'openPage') as { view: string };
  const { view } = opened;
  assert.deepEqual(opened, { type: 'openPage', project: 'shop', view, url: 'http://localhost:3000/cart' });
  assert.ok(d.$('.page .viewPlace') && !d.$('.page .fileNone'));
  const is = (more: object = {}) => d.hear({ type: 'view', view, says: 'is', url: 'http://localhost:3000/cart?a=1', title: 'Cart', back: false, busy: false, ...more });
  d.window.document.activeElement.blur();
  is();
  assert.equal(d.$('.pageAddress input').value, 'localhost:3000/cart?a=1');
  assert.ok(d.button('Back').disabled);
  // What the user writes stays while the page goes on.
  d.$('.pageAddress input').focus();
  d.type('.pageAddress input', 'localhost:40');
  is({ back: true });
  assert.equal(d.$('.pageAddress input').value, 'localhost:40');
  d.$('.pageAddress input').blur();
  assert.equal(d.$('.pageAddress input').value, 'localhost:3000/cart?a=1');
  d.press('Back');
  d.press('Load it again');
  assert.deepEqual(
    d.said().filter((c) => c.type === 'steerView'),
    [
      { type: 'steerView', view, to: 'back' },
      { type: 'steerView', view, to: 'reload' },
    ],
  );

  // A page that changes its title all the time doesn't take away what the user reads or presses.
  d.hear({ type: 'view', view, says: 'leads', url: 'https://a.example/' });
  const yes = d.button('Open it in the browser');
  go('example.com');
  is({ title: 'Cart 2' });
  assert.equal(d.button('Open it in the browser'), yes);
  assert.match(d.text('.page .fileNone'), /Only pages of this computer/);
  d.$('.pageAddress input').dispatchEvent(new d.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.ok(d.$('.page .viewPlace'));
  d.$('.pageAddress input').blur();
  d.hear({ type: 'view', view, says: 'loads' });
  assert.doesNotMatch(d.text('.page .viewBar'), /a\.example/);
  d.hear({ type: 'view', view, says: 'needs', what: 'It wants to save “a.pdf”.', url: 'http://localhost:3000/a.pdf' });
  assert.match(d.text('.page .viewBar'), /It wants to save “a\.pdf”\. Only your browser can do that\./);
  d.press('Stay here');

  // Without its server, it says so.
  d.hear({ type: 'view', view, says: 'fails', why: 'nothing answers there.' });
  assert.match(d.text('.page .fileNone'), /localhost:3000 can’t be shown: nothing answers there\./);
  assert.equal(d.$('.page .viewPlace'), null);
  d.said();
  d.press('Try again');
  assert.deepEqual(
    d.said().find((c) => c.type === 'openPage'),
    { type: 'openPage', project: 'shop', view, url: 'http://localhost:3000/cart?a=1' },
  );
  assert.ok(d.$('.page .viewPlace'));

  go('file:///w/my%20deck.html#/16');
  assert.deepEqual(
    d
      .said()
      .filter((c) => c.type === 'openPage')
      .at(-1),
    { type: 'openPage', project: 'shop', view, url: 'file:///w/my%20deck.html#/16' },
  );
  d.hear({ type: 'view', view, says: 'fails', why: 'it is gone.' });
  assert.match(d.text('.page .fileNone'), /^my deck\.html can’t be shown: it is gone\./);
  go('3000/cart');

  // There are always tabs for the files and the page.
  const tabs = () =>
    [...d.window.document.querySelectorAll('.besideTabs button')].filter((b: any) => !b.hidden).map((b: any) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`);
  d.press('Files');
  assert.deepEqual(tabs(), ['Files*', 'Changes', 'Page']);
  d.hear({ type: 'changes', project: 'shop', page: 'c1', changes: { title: 'Edit', files: [] } });
  assert.deepEqual(tabs(), ['Files', 'Changes*', 'Page']);
  d.$('[data-name="beside page"]').click();
  assert.deepEqual(tabs(), ['Files', 'Changes', 'Page*']);
  assert.ok(isSeen());
  // Another chat of the project has no changes, but the same page.
  d.state({ projects: [shop], front: { project: 'shop', page: 'c2' }, layout: 'side' });
  assert.deepEqual(tabs(), ['Files', 'Changes', 'Page*']);
  assert.ok(isSeen());

  // A project that closes takes its page along. The next time, it is where the user left it.
  d.said();
  d.state({ projects: [], layout: 'side' });
  assert.deepEqual(
    d.said().filter((c) => c.type === 'closeView'),
    [{ type: 'closeView', view }],
  );
  d.state({ projects: [{ ...shop, pages: { urls: ['http://localhost:3000/cart'], front: 0 } }], front, layout: 'side' });
  d.press('Page');
  assert.deepEqual(
    d.said().flatMap((c) => (c.type === 'openPage' ? [c.url] : [])),
    ['http://localhost:3000/cart'],
  );
  assert.deepEqual(d.errors, []);
});

test('desk: one button opens what is next to the chat, at the tab that was seen last', () => {
  const d = openDesk();
  const shop = projectOf('shop', { chats: [chat('c1'), chat('c2')] });
  const front = { project: 'shop', page: 'c1' };
  d.state({ projects: [shop], front, layout: 'side' });
  assert.equal(d.$('.top [aria-label="Page"], .top [aria-label="Files"]'), null);
  const isOpen = () => [!d.$('.beside').hidden, d.button('Side panel').getAttribute('aria-pressed') === 'true'];
  const tabs = () => d.all('.besideTabs button:not([hidden])').map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`);
  d.press('Side panel');
  assert.deepEqual(
    [isOpen(), tabs()],
    [
      [true, true],
      ['Files*', 'Changes', 'Page'],
    ],
  );
  assert.equal(d.$('.page'), null, 'it begins once it is chosen');
  d.press('Page');
  assert.deepEqual(tabs(), ['Files', 'Changes', 'Page*']);
  d.press('Side panel');
  assert.deepEqual([isOpen(), d.$('.page'), d.$('.files')], [[false, false], null, null]);
  d.press('Side panel');
  assert.deepEqual(tabs(), ['Files', 'Changes', 'Page*']);
  // The keys go to one of them, and hide it if it is seen.
  d.hear({ type: 'menu', does: 'files' });
  assert.deepEqual(tabs(), ['Files*', 'Changes', 'Page']);
  d.hear({ type: 'menu', does: 'files' });
  assert.deepEqual(isOpen(), [false, false]);
  // Changes open it by themselves. When it is hidden, they wait there, because an agent can wait for the answer.
  d.hear({ type: 'changes', project: 'shop', page: 'c1', changes: { title: 'Edit', proposal: 1, files: [] } });
  assert.deepEqual(
    [isOpen(), tabs()],
    [
      [true, true],
      ['Files', 'Changes*', 'Page'],
    ],
  );
  d.press('Side panel');
  assert.deepEqual(isOpen(), [false, false]);
  d.press('Side panel');
  assert.deepEqual(tabs(), ['Files*', 'Changes', 'Page']);
  d.press('Side panel');
  d.hear({ type: 'changes', project: 'shop', page: 'c1', changes: { title: 'Another', files: [] } });
  assert.deepEqual(tabs(), ['Files', 'Changes*', 'Page']);
  d.press('Close the changes');
  assert.deepEqual(isOpen(), [false, false], 'nothing else was open');
  assert.deepEqual(d.errors, []);
});

test('desk: a project can have several pages next to its chats, which come back the next time', async () => {
  const d = openDesk();
  const shop = projectOf('shop', { chats: [chat('c1')], pages: { urls: ['http://localhost:1/a', 'file:///w/deck.html'], front: 1 } });
  d.state({ projects: [shop], front: { project: 'shop', page: 'c1' }, layout: 'side' });
  d.press('Side panel');
  d.$('[data-name="beside page"]').click();
  const opened = () => d.said().flatMap((c) => (c.type === 'openPage' ? [[c.view, c.url]] : []));
  const names = () => d.all('.pageTab .row').map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`);
  const isSeen = () => d.all('.page > .fileView').map((b) => !b.hidden);
  // Only the one in front loads.
  const [[deck, url], ...others] = opened();
  assert.deepEqual([url, others, names(), isSeen()], ['file:///w/deck.html', [], ['localhost:1', 'deck.html*'], [false, true]]);
  d.hear({ type: 'view', view: deck, says: 'is', url: 'file:///w/deck.html#/2', title: '<b>Deck', back: true, busy: false });
  assert.deepEqual(names(), ['localhost:1', '<b>Deck*']);
  d.all('.pageTab .row')[0].click();
  const [[first]] = opened();
  assert.deepEqual([names(), isSeen(), d.$('.pageAddress input').value, d.button('Back').disabled], [['localhost:1*', '<b>Deck'], [true, false], 'localhost:1/a', true]);
  // A link opens one next to its own, and one from a page in the back stays there.
  d.hear({ type: 'view', view: first, says: 'opens', url: 'http://localhost:1/new' });
  assert.deepEqual([names(), opened().map(([, to]) => to)], [['localhost:1', 'localhost:1*', '<b>Deck'], ['http://localhost:1/new']]);
  d.hear({ type: 'view', view: deck, says: 'opens', url: 'file:///w/b.html' });
  assert.deepEqual([names(), opened()], [['localhost:1', 'localhost:1*', '<b>Deck', 'b.html'], []]);
  // What happens in the back says nothing in front.
  d.hear({ type: 'view', view: deck, says: 'fails', why: 'it stopped by itself.' });
  assert.equal(d.$('.page > .fileView:not([hidden]) .fileNone'), null);
  d.said();
  await new Promise((r) => setTimeout(r, 1100));
  assert.deepEqual(
    d.said().filter((c) => c.type === 'keepPages'),
    [{ type: 'keepPages', project: 'shop', pages: { urls: ['http://localhost:1/a', 'http://localhost:1/new', 'file:///w/deck.html#/2', 'file:///w/b.html'], front: 1 } }],
  );
  d.press('New page');
  assert.equal(d.document.activeElement, d.$('.pageAddress input'));
  assert.match(d.text('.page > .fileView:not([hidden]) .fileNone'), /Start the server/);
  for (let i = 0; i < 9; i++) d.press('New page');
  assert.deepEqual([names().length, d.button('New page').disabled], [10, true]);
  // There is no room for another one, so it takes the place of its own.
  d.said();
  d.hear({ type: 'view', view: first, says: 'opens', url: 'http://localhost:1/last' });
  assert.deepEqual(opened(), [[first, 'http://localhost:1/last']]);
  while (names().length > 1) d.$('.pageTab:last-child .close').click();
  assert.ok(d.$('.pageTabs').hidden);
  assert.deepEqual(
    d
      .said()
      .flatMap((c) => (c.type === 'closeView' ? [c.view] : []))
      .includes(deck),
    true,
  );
  assert.deepEqual(d.errors, []);
});

test('desk: a page is shown as on another screen, and searched', () => {
  const d = openDesk();
  const shop = projectOf('shop', { chats: [chat('c1')], pages: { urls: ['http://localhost:1/'], front: 0 } });
  d.state({ projects: [shop], front: { project: 'shop', page: 'c1' }, layout: 'side' });
  d.press('Side panel');
  d.$('[data-name="beside page"]').click();
  const { view } = d.said().find((c) => c.type === 'openPage') as { view: string };
  const said = (type: string) => d.said().filter((c) => c.type === type);
  d.$('.page [aria-label="More"]').click();
  d.press('Phone');
  assert.deepEqual(said('sizeView'), [{ type: 'sizeView', view, size: { width: 375, height: 667 } }]);
  assert.equal(d.text('.pageSize'), '375');
  d.$('.pageSize').click();
  assert.deepEqual(said('sizeView'), [{ type: 'sizeView', view }]);
  assert.ok(d.$('.pageSize').hidden);

  d.key('.pageAddress input', 'f', { metaKey: true });
  assert.equal(d.document.activeElement, d.$('.findIn input'));
  d.type('.findIn input', 'cart');
  d.hear({ type: 'view', view, says: 'found', at: 1, of: 3 });
  assert.equal(d.text('.findIn .dim'), '1 of 3');
  d.press('Next one');
  d.key('.findIn input', 'Enter', { shiftKey: true });
  d.key('.findIn input', 'Escape');
  assert.deepEqual(said('findInView'), [
    { type: 'findInView', view, text: 'cart' },
    { type: 'findInView', view, text: 'cart', next: 'next' },
    { type: 'findInView', view, text: 'cart', next: 'previous' },
    { type: 'findInView', view, text: '' },
  ]);
  assert.ok(d.$('.findIn').hidden);
  // Pressed in the page itself.
  d.hear({ type: 'view', view, says: 'finds' });
  assert.equal(d.$('.findIn').hidden, false);
  d.$('.page [aria-label="More"]').click();
  d.press('Developer tools');
  assert.deepEqual(said('toolsOfView'), [{ type: 'toolsOfView', view }]);
  assert.deepEqual(fitted({ width: 1440, height: 900 }, { width: 720, height: 700 }), { width: 720, height: 450 });
  assert.deepEqual(fitted({ width: 375, height: 667 }, { width: 800, height: 800 }), { width: 375, height: 667 });
  assert.deepEqual(d.errors, []);
});

test('desk: comments on a page are written in the window, and stay until they are sent', async () => {
  const d = openDesk();
  const shop = projectOf('shop', { chats: [chat('c1', '', 'Fix the cart')], pages: { urls: ['http://localhost:3000/'], front: 0 } });
  d.state({ projects: [shop], front: { project: 'shop', page: 'c1' }, layout: 'side' });
  d.press('Page');
  const { view } = d.said().find((c) => c.type === 'openPage') as { view: string };
  const picks = () => d.said().flatMap((c) => (c.type === 'pickIn' ? [c.is] : []));
  let id = 0;
  const at = (name: string) => ({
    id: ++id,
    element: { tag: '<b>', selector: '#a', page: 'http://localhost:3000/' },
    name,
    box: { x: 10, y: 10, width: 20, height: 20 },
    view: { width: 400, height: 500 },
    place: 'here',
    title: 'Shop',
    picture: 'aa==',
  });
  const picked = (name: string) => d.hear({ type: 'view', view, says: 'picked', it: at(name) });
  const chips = () => d.all('.pointChip').map((b: any) => b.textContent);
  const write = (text: string) => {
    d.type('.pointCard textarea', text);
    d.$('.pointCard').dispatchEvent(new d.window.Event('submit', { cancelable: true, bubbles: true }));
  };
  d.hear({ type: 'notes', project: 'shop', notes: [] });
  picked('Nobody');
  assert.equal(d.$('.pointCard'), null, 'nobody asked for it');
  d.press('Comment on the page');
  assert.deepEqual(picks(), [true]);
  assert.match(d.text('.page .points'), /Click something to comment on it/);
  picked('SaveButton');
  assert.equal(d.text('.pointCard'), 'SaveButtonAddCancel');
  d.hear({ type: 'view', view, says: 'source', id, source: 'src/a.tsx:1:2' });
  assert.equal(d.text('.pointCard'), 'SaveButtonsrc/a.tsx:1:2AddCancel');
  assert.match(d.$('.viewPlace').style.backgroundImage, /data:image\/jpeg;base64,aa==/);
  write('  ');
  assert.ok(d.$('.pointCard'), 'an empty one is none');
  write('Make it blue');
  assert.equal(d.$('.pointCard'), null);
  assert.equal(d.$('.viewPlace').style.backgroundImage, '');
  assert.deepEqual(picks(), [true], 'and on to the next one');
  picked('Title');
  write('Shorter');
  assert.deepEqual(chips(), ['1SaveButton', '2Title']);
  // Each can be changed, and taken away.
  d.all('.pointChip')[0].click();
  assert.equal(d.$('.pointCard textarea').value, 'Make it blue');
  write('Make it red');
  assert.equal(d.all('.pointChip')[0].title, 'Make it red');
  d.all('.pointChip')[1].click();
  d.press('Delete');
  assert.deepEqual(chips(), ['1SaveButton']);
  // Without a chat, there is nobody to send them to.
  assert.deepEqual([d.button('Send').disabled, d.button('Send').title], [false, 'To “Fix the cart”']);
  d.state({ projects: [shop], front: { project: 'shop', page: 'hub' }, layout: 'side' });
  assert.equal(d.button('Send').disabled, true);
  d.state({ projects: [shop], front: { project: 'shop', page: 'c1' }, layout: 'side' });
  // The buttons stay the same ones while an agent works, and the page's own questions come first.
  const chip = d.$('.pointChip');
  d.state({ projects: [shop], front: { project: 'shop', page: 'c1' }, layout: 'side' });
  assert.equal(d.$('.pointChip'), chip);
  d.hear({ type: 'view', view, says: 'leads', url: 'https://a.example/' });
  assert.match(d.text('.page .viewBar'), /Leads to “a\.example”/);
  assert.equal(d.$('.points'), null);
  await new Promise((r) => setTimeout(r, 850));
  d.press('Stay here');
  assert.ok(d.$('.points'));
  // Another number, or the end of it, doesn't lose what is written now. Cancel and Escape do.
  d.press('Comment on the page');
  picked('Late');
  assert.equal(d.$('.pointCard'), null);
  d.press('Comment on the page');
  picked('Footer');
  d.type('.pointCard textarea', 'Smaller');
  d.$('.pointChip').click();
  assert.deepEqual(chips(), ['1SaveButton', '2Footer']);
  d.type('.pointCard textarea', 'No');
  const escape = (on: any, more: object = {}) => on.dispatchEvent(new d.window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true, ...more }));
  // One that takes back half a word in Chinese or Japanese, and one that is for something else in the window.
  escape(d.$('.pointCard textarea'), { isComposing: true });
  escape(d.$('.top button'));
  assert.ok(d.$('.pointCard'));
  escape(d.$('.pointCard textarea'));
  assert.equal(d.$('.pointCard'), null);
  assert.equal(d.all('.pointChip')[0].title, 'Make it red');
  d.all('.pointChip')[1].click();
  d.press('Delete');
  // Its page can fail while the user writes.
  picked('Header');
  d.type('.pointCard textarea', 'Later');
  d.hear({ type: 'view', view, says: 'unpicked' });
  d.hear({ type: 'view', view, says: 'fails', why: 'it stopped by itself.' });
  assert.ok(d.$('.pointCard'));
  d.press('Cancel');
  assert.match(d.text('.page .fileNone'), /it stopped by itself/);
  assert.equal(d.button('Comment on the page').disabled, true);
  d.hear({ type: 'view', view, says: 'picked', it: at('Nobody') });
  assert.equal(d.$('.pointCard'), null);
  d.hear({ type: 'view', view, says: 'loads' });
  d.press('Comment on the page');
  // Escape in the page ends it, and the comments are still there.
  d.hear({ type: 'view', view, says: 'unpicked' });
  assert.equal(d.button('Comment on the page').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(chips(), ['1SaveButton']);
  // Nothing that was written is lost.
  d.press('Comment on the page');
  picked('Title');
  d.type('.pointCard textarea', 'Half a thought');
  // The app keeps them with every change, and they are there again with the panel, in the files too.
  const kept = () =>
    (
      d
        .said()
        .filter((c) => c.type === 'keepNotes')
        .at(-1) as { notes: Note[] } | undefined
    )?.notes.map((n) => n.text);
  assert.deepEqual(kept(), ['Make it red']);
  d.press('Close the page');
  assert.equal(d.$('.toast'), null);
  assert.deepEqual(kept(), ['Make it red', 'Half a thought']);
  d.press('Side panel');
  assert.deepEqual(chips(), ['1SaveButton', '2Title']);
  d.press('Files');
  assert.deepEqual(d.all('.files .pointChip').length, 2);
  assert.deepEqual(d.errors, []);
});

test('desk: what was said about a page the last time is there again, and nothing is written over it before', () => {
  const d = openDesk();
  const shop = projectOf('shop', { chats: [chat('c1')], pages: { urls: ['http://localhost:3000/'], front: 0 } });
  d.state({ projects: [shop], front: { project: 'shop', page: 'c1' }, layout: 'side' });
  d.press('Page');
  const { view } = d.said().find((c) => c.type === 'openPage') as { view: string };
  const picked = { ...PICKED, id: 1 };
  const write = (name: string, text: string) => {
    d.hear({ type: 'view', view, says: 'picked', it: { ...picked, id: 1, name } });
    d.type('.pointCard textarea', text);
    d.press('Add');
  };
  const kept = () => d.said().flatMap((c) => (c.type === 'keepNotes' ? [c.notes.map((n) => [n.text, n.picked.element.source])] : []));
  d.press('Comment on the page');
  write('New', 'Now');
  assert.deepEqual(kept(), []);
  d.hear({ type: 'notes', project: 'shop', notes: [{ text: 'Before', picked: { ...picked, name: 'Old' } }] });
  assert.deepEqual(
    d.all('.pointChip').map((b: any) => b.textContent),
    ['1Old', '2New'],
  );
  assert.deepEqual(kept(), [
    [
      ['Before', undefined],
      ['Now', undefined],
    ],
  ]);
  // The number of a part begins again with the app, so this isn't about the old one.
  d.hear({ type: 'view', view, says: 'source', id: 1, source: 'a.tsx:1' });
  assert.deepEqual(kept(), [
    [
      ['Before', undefined],
      ['Now', 'a.tsx:1'],
    ],
  ]);
  d.press('Throw these comments away');
  assert.deepEqual(kept(), [[]]);
  assert.match(d.text('.toast'), /#1 Before\n#2 Now/);
  assert.deepEqual(d.errors, []);
});

test('desk: the user draws on a picture of the page, and it becomes a note like the others', async () => {
  const d = openDesk();
  // It knows only pointers that are really there.
  d.window.Element.prototype.setPointerCapture = () => {};
  const shop = projectOf('shop', { chats: [chat('c1')], pages: { urls: ['http://localhost:3000/'], front: 0 } });
  d.state({ projects: [shop], front: { project: 'shop', page: 'c1' }, layout: 'side' });
  d.press('Page');
  d.hear({ type: 'notes', project: 'shop', notes: [] });
  const { view } = d.said().find((c) => c.type === 'openPage') as { view: string };
  const did = () => d.said().flatMap((c) => (c.type === 'shootView' ? ['shoot'] : c.type === 'pickIn' ? [c.is ? 'pick' : 'stop'] : []));
  const shot = { page: 'http://localhost:3000/', view: { width: 400, height: 500 }, place: 'here', title: 'Shop', picture: 'aa==' };
  const line = (...points: [number, number][]) =>
    points.forEach(([clientX, clientY], i) =>
      d.$('.sketch').dispatchEvent(new d.window.MouseEvent(i === 0 ? 'pointerdown' : i === points.length - 1 ? 'pointerup' : 'pointermove', { clientX, clientY, button: 0, bubbles: true })),
    );
  const lines = () => d.all('.sketch .line').map((p: any) => p.getAttribute('d'));
  const key = (key: string, on: any = d.document.body, more: object = {}) => on.dispatchEvent(new d.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
  d.hear({ type: 'view', view, says: 'shot', it: shot });
  assert.equal(d.$('.sketch'), null, 'nobody asked for it');
  d.press('Comment on the page');
  d.press('Draw');
  assert.deepEqual(did(), ['pick', 'shoot']);
  d.hear({ type: 'view', view, says: 'picked', it: PICKED });
  assert.equal(d.$('.pointCard'), null, 'a click from before');
  d.hear({ type: 'view', view, says: 'shot', it: shot });
  assert.match(d.$('.viewPlace').style.backgroundImage, /aa==/);
  assert.ok(d.button('Add').disabled && d.button('Undo').disabled);
  line([10, 10], [11, 10]);
  assert.deepEqual(lines(), [], 'a click is no line');
  line([10, 10], [20, 10], [30, 20]);
  d.press('Box');
  line([5, 5], [40, 45]);
  d.press('Arrow');
  line([100, 100], [900, 100]);
  assert.deepEqual(lines().slice(0, 2), ['M10 10L20 10L30 20', 'M5 5H40V45H5Z']);
  assert.match(lines()[2], /^M100 100L400 100M/, 'it ends at the edge of the page');
  key('z', d.document.body, { metaKey: true });
  assert.equal(lines().length, 2);
  // In the text, that is for the text, and so are the letters of the tools.
  d.type('.points input', 'Move this');
  key('z', d.$('.points input'), { metaKey: true });
  key('g', d.$('.points input'));
  assert.equal(lines().length, 2);
  did();
  key('Enter', d.$('.points input'));
  assert.equal(d.$('.sketch'), null);
  assert.deepEqual([d.text('.pointChip'), d.$('.pointChip').title, did()], ['1Drawing', 'Move this', ['pick']]);
  // Looked at again: it can lose its text, and is still something.
  d.$('.pointChip').click();
  assert.equal(lines().length, 2);
  d.type('.pointCard textarea', '');
  d.$('.pointCard').dispatchEvent(new d.window.Event('submit', { cancelable: true, bubbles: true }));
  assert.equal(d.$('.pointCard'), null);
  const { notes } = d.sent.filter((c) => c.type === 'keepNotes').at(-1) as { notes: Note[] };
  assert.deepEqual([notes[0].text, notes[0].shapes!.map((s) => s.tool), notes[0].picked.box], ['', ['pen', 'box'], { x: 2, y: 2, width: 41, height: 46 }]);
  // Escape throws only this one away, and the keys choose a tool, in the page too.
  d.hear({ type: 'view', view, says: 'tool', tool: 'draw' });
  d.hear({ type: 'view', view, says: 'shot', it: shot });
  line([10, 10], [90, 90]);
  key('Escape');
  assert.deepEqual([d.$('.sketch'), d.all('.pointChip').length, d.button('Comment').getAttribute('aria-pressed')], [null, 1, 'true']);
  did();
  for (const k of ['d', 'g', 'a']) key(k);
  assert.deepEqual(did(), ['shoot', 'pick', 'pick']);
  // What was drawn isn't lost with the panel.
  key('d');
  d.hear({ type: 'view', view, says: 'shot', it: shot });
  line([10, 10], [90, 90]);
  d.press('Close the page');
  assert.equal((d.sent.filter((c) => c.type === 'keepNotes').at(-1) as { notes: Note[] }).notes.length, 2);
  assert.deepEqual(d.errors, []);
});

test('desk: page details and Copy, and Grab needs a chat', async () => {
  const d = openDesk();
  const shop = projectOf('shop', { chats: [chat('c1')], pages: { urls: ['http://localhost:3000/'], front: 0 } });
  const show = (page: string, withDetails = false) => d.state({ projects: [shop], front: { project: 'shop', page }, layout: 'side', ...(withDetails && { withDetails }) });
  show('c1');
  d.press('Page');
  d.hear({ type: 'notes', project: 'shop', notes: [{ text: 'Blue', picked: { ...PICKED, details: { html: '<b>Hi</b>', path: 'html > b', size: '3 × 4' } } }] });
  d.press('Comment on the page');
  const copied: string[] = [];
  Object.defineProperty(d.window.navigator, 'clipboard', { value: { writeText: async (x: string) => void copied.push(x) } });
  d.press('Copy as text');
  await new Promise((r) => setTimeout(r, 5));
  assert.match(d.text('.points'), /Copied/);
  assert.equal(copied[0], '#1 Blue\nSaveButton <b>\nSelector: #a\nPage: http://localhost:3000/');
  d.press('Page details');
  assert.deepEqual(d.said().at(-1), { type: 'withDetails', is: true });
  show('c1', true);
  assert.equal(d.button('Page details').getAttribute('aria-pressed'), 'true');
  d.press('Copy as text');
  assert.match(copied[1], /Path: html > b\nSize: 3 × 4\nHTML: <b>Hi<\/b>$/);
  assert.equal(d.button('Grab').disabled, false);
  show('hub', true);
  assert.deepEqual([d.button('Grab').disabled, d.button('Grab').title], [true, 'Go to a chat of this project first']);
  assert.deepEqual(d.errors, []);
});

test('desk: comments on a web page of the project wait while the user looks at another file', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] })], front: { project: 'shop', page: 'c1' }, layout: 'side' });
  d.hear({ type: 'showFile', project: 'shop', file: 'a.html' });
  d.hear({ type: 'file', project: 'shop', file: { file: 'a.html', kind: 'text', text: '<p>one' } });
  const { view } = d.said().find((c) => c.type === 'openView') as { view: string };
  d.press('Comment on the page');
  const it = {
    id: 1,
    element: { tag: '<p>', selector: 'p', page: 'a.html' },
    name: '<p>',
    box: { x: 1, y: 1, width: 2, height: 2 },
    view: { width: 9, height: 9 },
    place: 'here',
    title: '',
    picture: 'aa==',
  };
  d.hear({ type: 'view', view, says: 'picked', it });
  d.type('.pointCard textarea', 'Longer');
  d.press('Code');
  // They can be sent from there too.
  assert.equal(d.$('.fileView'), null);
  assert.deepEqual([d.text('.rest .points b'), d.$('.pointChip').disabled, d.button('Send').disabled], ['1', true, false]);
  d.press('Back to the list');
  assert.ok(d.$('.files .rest .points'));
  d.hear({ type: 'showFile', project: 'shop', file: 'b.html' });
  d.hear({ type: 'file', project: 'shop', file: { file: 'b.html', kind: 'text', text: '<p>two' } });
  d.press('Preview');
  assert.ok(d.$('.fileView > .points') && !d.$('.rest .points') && !d.$('.pointChip').disabled);
  // A page that can't be shown says so, and they are still there.
  const other = d.$('.fileView');
  d.hear({
    type: 'view',
    view: (
      d
        .said()
        .filter((c) => c.type === 'openView')
        .at(-1) as { view: string }
    ).view,
    says: 'fails',
    why: 'no.',
  });
  assert.ok(other.querySelector('.viewBar:not(.points)') && d.$('.rest .points'));
  d.press('Throw these comments away');
  assert.match(d.text('.toast'), /Longer/);
  assert.equal(d.$('.points'), null);
  assert.deepEqual(d.errors, []);
});

test('desk: what is next to a chat can be made wider, with the keys too', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] })], front: { project: 'shop', page: 'c1' }, layout: 'side' });
  d.press('Files');
  const pane = d.$('.beside');
  const edge = d.$('.besideEdge');
  const width = () => pane.style.getPropertyValue('--width');
  Object.defineProperty(pane, 'offsetWidth', { get: () => parseInt(width()) || 400 });
  Object.defineProperty(pane.parentElement, 'clientWidth', { value: 1000 });
  const key = (k: string) => edge.dispatchEvent(new d.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  key('ArrowLeft');
  assert.deepEqual([width(), edge.getAttribute('aria-valuenow'), edge.getAttribute('aria-valuemax')], ['440px', '440', '700']);
  for (let i = 0; i < 9; i++) key('ArrowLeft');
  assert.equal(width(), '700px', 'the chat keeps its room');
  for (let i = 0; i < 20; i++) key('ArrowRight');
  assert.equal(width(), '320px');
  edge.dispatchEvent(new d.window.Event('dblclick'));
  assert.equal(width(), '');
  assert.deepEqual(d.errors, []);
});

test('desk: only an address of this computer is one for the running page', () => {
  for (const [typed, url] of [
    ['3000', 'http://localhost:3000/'],
    [':5173/a?b#c', 'http://localhost:5173/a?b#c'],
    [' localhost:80 ', 'http://localhost/'],
    ['http://127.0.0.1:8080', 'http://127.0.0.1:8080/'],
    ['0.0.0.0:8000', 'http://localhost:8000/'],
    ['[::1]:3000', 'http://[::1]:3000/'],
    ['https://shop.localhost:3000/', 'https://shop.localhost:3000/'],
    ['LOCALHOST:3000', 'http://localhost:3000/'],
    ['file:///w/deck.html#/16', 'file:///w/deck.html#/16'],
    ['/w/my deck.HTM?a=1#b', 'file:///w/my%20deck.HTM?a=1#b'],
    ...[
      '',
      'shop',
      'example.com:3000',
      'localhost.example.com',
      'http://localhost@example.com',
      'http://localhost:1@example.com',
      '127.0.0.1.example.com',
      'xlocalhost:3000',
      '192.168.1.2:3000',
      'file:///a',
      '/a.txt',
      'file://server/a.html',
      '//server/a.html',
      'javascript:alert(1)',
      'ftp://localhost/',
    ].map((x) => [x, undefined]),
  ])
    assert.equal(ownPage(typed!), url, typed);
});

test('desk: a web page is a view in its place, and only the user leads out of it', async () => {
  const d = openDesk();
  const { HTMLElement } = d.window;
  let box = { left: 500, top: 100, right: 900, bottom: 600, width: 400, height: 500 };
  const seen = (el: any): boolean => !el || (!el.hidden && seen(el.parentElement));
  HTMLElement.prototype.getBoundingClientRect = function () {
    const isPlace = this.classList.contains('viewPlace') && this.isConnected && seen(this);
    return isPlace
      ? box
      : this.classList.contains('menu')
        ? { left: 600, top: 0, right: 800, bottom: 200, width: 200, height: 200 }
        : this.classList.contains('toast')
          ? { left: 600, top: 500, right: 880, bottom: 580, width: 280, height: 80 }
          : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  };
  const drawn = () => new Promise((r) => setTimeout(r, 60));
  const views = () => d.said().filter((c) => /View$/.test(c.type));
  const projects = [projectOf('shop', { chats: [chat('c1')] }), projectOf('blog', { chats: [chat('c1')] })];
  d.state({ projects, front: { project: 'shop', page: 'c1' } });
  d.hear({ type: 'showFile', project: 'shop', file: 'docs/a.html' });
  d.hear({ type: 'file', project: 'shop', file: { file: 'docs/a.html', kind: 'text', text: '<p>one' } });
  const [opened] = views() as { view: string }[];
  const { view } = opened;
  assert.deepEqual(opened, { type: 'openView', project: 'shop', view, file: 'docs/a.html' });
  await drawn();
  assert.deepEqual(views(), [{ type: 'placeView', view, place: { x: 500, y: 100, width: 400, height: 500 } }]);
  // It loads itself again after a change, and follows its place.
  d.hear({ type: 'file', project: 'shop', file: { file: 'docs/a.html', kind: 'text', text: '<p>two' } });
  box = { ...box, left: 600, width: 300 };
  d.window.dispatchEvent(new d.window.Event('resize'));
  await drawn();
  assert.deepEqual(views(), [{ type: 'placeView', view, place: { x: 600, y: 100, width: 300, height: 500 } }]);
  // A menu goes in front: first a picture, then it goes.
  d.$('.top .layout').click();
  await drawn();
  assert.deepEqual(views(), [{ type: 'stillView', view }]);
  d.hear({ type: 'view', view, says: 'still', picture: 'data:image/png;base64,AAAA' });
  assert.deepEqual(views(), [{ type: 'placeView', view }]);
  assert.match(d.$('.viewPlace').style.backgroundImage, /data:image\/png/);
  d.$('.top .layout').click();
  await drawn();
  assert.deepEqual(views(), [{ type: 'placeView', view, place: { x: 600, y: 100, width: 300, height: 500 } }]);
  // Another project is in front, and this one again: it was there all the time.
  d.state({ projects, front: { project: 'blog', page: 'c1' } });
  await drawn();
  assert.deepEqual(views(), [{ type: 'placeView', view }]);
  d.state({ projects, front: { project: 'shop', page: 'c1' } });
  await drawn();
  assert.equal(views().length, 1);
  d.$('.viewPlace').focus();
  assert.deepEqual(views(), [{ type: 'focusView', view }]);
  // What it says is text, whatever it is.
  assert.match(d.text('.viewBar'), /locked in/);
  d.hear({ type: 'view', view, says: 'misses', hosts: ['<img src=x>.com'] });
  assert.match(d.text('.viewBar'), /Not loaded from the web: “<img src=x>\.com/);
  d.said();
  d.$('.viewBar button').click();
  assert.deepEqual(d.said(), [], 'the page chose when this comes, and the click can have been meant for something else');
  await new Promise((r) => setTimeout(r, 850));
  d.$('.viewBar button').click();
  assert.deepEqual(d.said(), [{ type: 'browseFile', project: 'shop', file: 'docs/a.html' }]);
  // Mended.
  d.hear({ type: 'view', view, says: 'fails', why: 'it stopped.' });
  assert.match(d.text('.viewBar'), /could not be shown: it stopped/);
  d.hear({ type: 'view', view, says: 'loads' });
  assert.match(d.text('.viewBar'), /locked in/);
  const url = 'https://github.com@evil.example/?a';
  d.hear({ type: 'view', view, says: 'leads', url });
  assert.match(d.text('.viewBar'), /Leads to “evil\.example”: https/);
  // The page chose when this comes, so a click that was meant for something else does nothing.
  d.$('.viewBar button').click();
  assert.deepEqual(d.said(), []);
  await new Promise((r) => setTimeout(r, 850));
  d.$('.viewBar button').click();
  assert.deepEqual(d.said(), [{ type: 'openLink', url }]);
  assert.match(d.text('.viewBar'), /locked in/);
  // The user leaves it with the keys, and finds it where they were after they saw its code.
  d.hear({ type: 'view', view, says: 'left' });
  assert.equal(d.document.activeElement.textContent, 'Preview');
  d.hear({ type: 'view', view, says: 'at', at: [0, 700] });
  // To another file, and back.
  d.hear({ type: 'view', view, says: 'goes', file: 'docs/b.html', part: 'x' });
  assert.deepEqual(d.said().slice(0, 2), [
    { type: 'closeView', view },
    { type: 'readFile', project: 'shop', file: 'docs/b.html' },
  ]);
  d.hear({ type: 'file', project: 'shop', file: { file: 'docs/b.html', kind: 'none', why: 'Too large.', isFile: true } });
  const next = views()[0] as { view: string };
  assert.deepEqual(next, { type: 'openView', project: 'shop', view: next.view, file: 'docs/b.html', part: 'x' });
  assert.notEqual(next.view, view);
  // Late news of the first one doesn't count.
  d.hear({ type: 'view', view, says: 'goes', file: 'docs/c.html' });
  assert.equal(d.text('.files h2'), 'b.html');
  d.hear({ type: 'view', view: next.view, says: 'at', at: [0, 40] });
  d.press('Code');
  assert.deepEqual([views(), d.text('.fileNone p')], [[{ type: 'closeView', view: next.view }], 'Too large.']);
  d.press('Preview');
  assert.deepEqual((views()[0] as { at?: number[] }).at, [0, 40]);
  d.press('Back to a.html');
  d.hear({ type: 'file', project: 'shop', file: { file: 'docs/a.html', kind: 'text', text: '<p>two' } });
  const last = views().at(-1) as { view: string; at?: number[] };
  assert.deepEqual(last.at, [0, 700]);
  // Notes of the app stand to its left, or it ends above them where there is no room.
  await drawn();
  const noteRoom = () => d.document.body.style.getPropertyValue('--viewed');
  assert.equal(noteRoom(), `${d.window.innerWidth - 600}px`);
  box = { ...box, left: 100, width: 800 };
  d.hear({ type: 'said', tone: 'info', text: 'A note' });
  await drawn();
  assert.equal(noteRoom(), '0px');
  assert.deepEqual((views().at(-1) as { place: object }).place, { x: 100, y: 100, width: 800, height: 392 });
  // Another project shows a page too. Going back and forth, the one in front has the say.
  d.state({ projects, front: { project: 'blog', page: 'c1' } });
  d.hear({ type: 'showFile', project: 'blog', file: 'x.html' });
  d.hear({ type: 'file', project: 'blog', file: { file: 'x.html', kind: 'text', text: '<p>' } });
  await drawn();
  d.state({ projects, front: { project: 'shop', page: 'c1' } });
  await drawn();
  assert.equal(noteRoom(), '0px');
  d.press('Close the files');
  assert.ok(views().some((c) => c.type === 'closeView' && c.view === last.view));
  assert.equal(noteRoom(), '');
  assert.deepEqual(d.errors, []);
});

test('tree: a folder with very many files shows the first ones, and all of them are found', () => {
  const names = Array.from({ length: MOST_IN_FOLDER + 5 }, (_, i) => `many/f${i}`);
  const tree = new Tree(names);
  assert.equal(tree.rows(new Set()).length, 1);
  const rows = tree.rows(new Set(['many']));
  assert.deepEqual(rows.at(-1), { left: 5, depth: 1 });
  assert.deepEqual(tree.find('f1004'), { found: ['many/f1004'], more: false });
  assert.equal(tree.find('many').more, true);
  assert.deepEqual(tree.find('  ').found.length > 0, true);
});

test('desk: all settings, and what the user types is not taken away by an answer', () => {
  const d = openDesk();
  d.said();
  d.hear({ type: 'menu', does: 'settings' });
  const items = [
    {
      name: 'openFilesIn',
      about: 'Where',
      type: 'choice' as const,
      choices: [
        { value: '', label: 'Usual' },
        { value: 'zed', label: 'Zed' },
      ],
      usual: '',
      value: '',
    },
    { name: 'maxBackgroundRuns', about: 'How many', type: 'number' as const, usual: 3, value: 5 },
    { name: 'schedules', about: 'On or off', type: 'switch' as const, usual: false, value: false },
  ];
  d.hear({ type: 'settings', items });
  assert.deepEqual(
    d.all('.setting').map((s) => s.querySelector('span').textContent),
    ['Open files in', 'Max background runs', 'Schedules'],
  );
  const change = (name: string, how: (el: any) => void) => {
    const el = d.$(`[data-setting="${name}"]`);
    how(el);
    el.dispatchEvent(new d.window.Event('change'));
  };
  change('openFilesIn', (el) => (el.value = 'zed'));
  change('schedules', (el) => (el.checked = true));
  change('maxBackgroundRuns', (el) => (el.value = ''));
  d.press('Use the usual one');
  assert.deepEqual(d.said(), [
    { type: 'loadSettings' },
    { type: 'setting', name: 'openFilesIn', value: 'zed' },
    { type: 'setting', name: 'schedules', value: true },
    { type: 'setting', name: 'maxBackgroundRuns', value: undefined },
    { type: 'setting', name: 'maxBackgroundRuns', value: undefined },
  ]);
  const number = d.$('[data-setting="maxBackgroundRuns"]');
  number.focus();
  number.value = '12';
  d.hear({ type: 'settings', items });
  assert.equal(d.$('[data-setting="maxBackgroundRuns"]').value, '12');
  d.press('Close');
  assert.equal(d.$('dialog'), null);
});

test('desk: an engine that ended says why, and can start again', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('shop', { state: 'ended', problem: 'Its program ended with the code 1.' })], front: { project: 'shop' } });
  assert.match(d.text('.side .problem'), /code 1/);
  d.said();
  d.press('Open again');
  d.press('Close');
  assert.deepEqual(d.said(), [
    { type: 'front', project: 'shop' },
    { type: 'closeProject', project: 'shop' },
  ]);
});

const LAYOUTS = ['side', 'tabs', 'wall', 'read'] as const;
const front = (project: string, page?: string) => ({ project, ...(page && { page }) });

test('desk: every layout has all chats, all pages and what waits, and a switch loads no page again', () => {
  const d = openDesk();
  const projects = [projectOf('shop', { chats: [chat('c1', 'you'), chat('c2')] }), projectOf('blog', { chats: [chat('c1', 'live')] })];
  const at = (layout: (typeof LAYOUTS)[number], page = 'c2') => d.state({ projects, front: front('shop', page), agents: AGENTS, layout });
  at('side');
  const frame = d.$('iframe');
  d.hear({ type: 'question', project: 'shop', id: 1, question: { kind: 'ask', tone: 'info', text: 'Delete it?', actions: ['Delete'] } });
  d.hear({ type: 'question', project: 'shop', id: 2, question: { kind: 'tell', tone: 'info', text: 'Done', actions: ['Open'] } });
  for (const layout of LAYOUTS) {
    at(layout);
    assert.ok(d.document.body.className.includes(`l-${layout}`));
    assert.ok(frame.isConnected && d.$('dialog') && d.$('.toast'), `${layout}: the page and the questions stay`);
    assert.ok(d.button('1 waits for you'), layout);
    // Everything is one press away at most, in the same list as in the side bar.
    if (layout !== 'side') d.button(layout === 'tabs' ? 'Pages' : 'Chats and pages').click();
    const list = d.$(layout === 'side' ? '.side' : '.side.over');
    assert.deepEqual(
      [...list.querySelectorAll('.chat .rowText')].map((x) => x.textContent),
      ['Chat c1', 'Chat c2', 'Chat c1'],
      layout,
    );
    assert.ok(list.querySelector('[data-tab="preferences"]') && list.textContent.includes('New project…'), layout);
    d.said();
    list.querySelector('[data-tab="home"]').click();
    assert.deepEqual(d.said(), [{ type: 'openTab', project: 'shop', tab: 'home' }], layout);
    // It is out of the way once the user is there.
    at(layout, 'hub');
    assert.equal(d.$('.side.over'), null, layout);
    assert.equal(d.all('.tile:not([hidden])').length, 1, layout);
    // Also from one page to the next, and to what is in front already.
    const opener = layout === 'side' ? undefined : layout === 'tabs' ? 'Pages' : 'Chats and pages';
    if (!opener) continue;
    for (const choose of ['[data-tab="inbox"]', '.chat .row']) {
      d.press(opener);
      d.$(`.side.over ${choose}`).click();
      assert.equal(d.$('.side.over'), null, `${layout}: ${choose}`);
    }
  }
  assert.deepEqual(d.errors, []);
});

test('desk: the layout is chosen from a menu with pictures', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('shop', { chats: [chat('c1')] })], front: front('shop', 'c1'), layout: 'tabs' });
  d.said();
  d.press('Layout and style: Tabs');
  assert.deepEqual(
    d.all('.menu .entry').map((e) => [e.querySelector('strong').textContent, e.getAttribute('aria-checked'), !!e.querySelector('svg')]),
    [
      ['Side bar', 'false', true],
      ['Tabs', 'true', true],
      ['Wall', 'false', true],
      ['Reading', 'false', true],
      ['Style and colors…', null, false],
    ],
  );
  d.press('Wall');
  assert.deepEqual(d.said(), [{ type: 'setting', name: 'layout', value: 'wall' }]);
});

test('desk: tabs go to a chat, close it, and start a new one in any project', () => {
  const d = openDesk();
  const projects = [projectOf('shop', { chats: [chat('c1'), chat('c2', 'live')] }), projectOf('blog', { chats: [chat('c1', 'done')] })];
  d.state({ projects, front: front('shop', 'c1'), agents: AGENTS, layout: 'tabs' });
  d.said();
  assert.deepEqual(
    d.all('.tab .row').map((b) => [b.title, b.getAttribute('aria-current')]),
    [
      ['Chat c1, in shop', 'page'],
      ['Chat c2, in shop', null],
      ['Chat c1, in blog', null],
    ],
  );
  d.all('.tab .row')[2].click();
  d.all('.tab .close')[2].click();
  d.press('New job');
  d.press('In blog…');
  d.press('Chat with Codex');
  assert.deepEqual(d.said(), [
    { type: 'front', project: 'blog', page: 'c1' },
    { type: 'closeChat', project: 'blog', page: 'c1' },
    { type: 'newChat', project: 'blog', agent: 'codex' },
  ]);
});

test('desk: on the wall four chats are seen, each says when the user is in it, and one can be large', async () => {
  const d = openDesk();
  const chats = ['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => chat(id));
  const at = (page: string, of = chats) => d.state({ projects: [projectOf('shop', { chats: of })], front: front('shop', page), agents: AGENTS, layout: 'wall' });
  at('c1');
  d.said();
  const tiles = () => d.all('.tile:not([hidden])').map((t) => t.getAttribute('aria-label'));
  assert.deepEqual([tiles(), d.$('.tile.front').getAttribute('aria-label')], [['Chat c1', 'Chat c2', 'Chat c3', 'Chat c4'], 'Chat c1']);
  const say = (i: number, data: object) => d.window.dispatchEvent(new d.window.MessageEvent('message', { data, source: d.all('iframe')[i].contentWindow }));
  /** The user clicks in a page, which says so. */
  const click = (i: number) => {
    d.all('iframe')[i].focus();
    say(i, { type: 'focus' });
  };
  click(1);
  assert.deepEqual(d.said(), [
    { type: 'front', project: 'shop', page: 'c2' },
    { type: 'page', project: 'shop', page: 'c2', command: { type: 'focus' } },
  ]);
  at('c2');
  d.said();
  // In front already, so nobody is told again.
  for (let i = 0; i < 2; i++) say(1, { type: 'focus' });
  assert.equal(d.said().length, 2);
  // The window put the cursor there itself, and the user is elsewhere by the time the page says so, however busy it was.
  at('c3');
  at('c4');
  d.said();
  await new Promise((r) => setTimeout(r, 350));
  say(2, { type: 'focus' });
  await new Promise((r) => setTimeout(r, 350));
  say(3, { type: 'focus' });
  assert.deepEqual(
    d.said().map((c) => c.type),
    ['page', 'page'],
  );
  assert.deepEqual([d.$('.tile[aria-current]').getAttribute('aria-label'), d.all('.tile[aria-current]').length], ['Chat c4', 1]);
  // The window can hear of a click a moment after the message.
  say(0, { type: 'focus' });
  d.all('iframe')[0].focus();
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(d.said()[1], { type: 'front', project: 'shop', page: 'c1' });
  d.press('1 more');
  d.press('Chat c5');
  assert.deepEqual(d.said(), [{ type: 'front', project: 'shop', page: 'c5' }]);
  // Changes need room, so the chat gets all of it.
  d.hear({ type: 'changes', project: 'shop', page: 'c2', changes: { title: 'x', files: [] } });
  assert.equal(d.$('.changes'), null);
  say(1, { type: 'showChanges' });
  assert.equal(d.said()[0].type, 'front');
  at('c2');
  assert.deepEqual([tiles(), !!d.$('.changes'), d.text('.top .title')], [['Chat c2'], true, 'Chat c2']);
  d.press('All chats');
  assert.equal(tiles().length, 4);
  d.press('Open Chat c3 large');
  assert.deepEqual(d.said().at(-1), { type: 'front', project: 'shop', page: 'c3' });
  at('c3');
  assert.deepEqual(tiles(), ['Chat c3']);
  // The way back is also on the side where the arrows were that made it large.
  d.press('Back to all chats');
  assert.deepEqual([tiles().length, d.$('.top [aria-label="Back to all chats"]')], [4, null]);
  d.press('Open Chat c3 large');
  // From a page of the settings, the sign with the bubble goes back to all chats.
  at('hub');
  d.said();
  d.press('Chats');
  assert.deepEqual(d.said(), [{ type: 'front', project: 'shop', page: 'c1' }]);
  at('c1');
  assert.equal(tiles().length, 4);
  // Only there is a chat that has the cursor also the one to go to.
  d.state({ projects: [projectOf('shop', { chats })], front: front('shop', 'hub'), layout: 'side' });
  d.said();
  say(1, { type: 'focus' });
  assert.deepEqual(
    d.said().map((c) => c.type),
    ['page'],
  );
  await new Promise((r) => setTimeout(r, 350));
  at('c1', []);
  assert.deepEqual([tiles(), d.text('.nothing p')], [[], '']);
  assert.deepEqual(d.errors, []);
});

test('desk: the open list stays as it is while something happens, and Escape goes back to its button', () => {
  const d = openDesk();
  const at = (layout: DeskState['layout'], page: string) => d.state({ projects: [projectOf('shop', { chats: [chat('c1')] })], front: front('shop', page), layout, agents: AGENTS });
  for (const [layout, opener] of [
    ['tabs', 'Pages'],
    ['wall', 'Chats and pages'],
    ['read', 'Chats and pages'],
  ] as const) {
    at(layout, 'hub');
    // Something that happens leaves it as it is, and Escape goes back to the button.
    d.press(opener);
    d.$('.side.over').scrollTop = 40;
    d.$('.side.over [data-tab="inbox"]').focus();
    at(layout, 'hub');
    assert.deepEqual([d.$('.side.over').scrollTop, d.document.activeElement.dataset.tab], [40, 'inbox'], layout);
    d.$('.side.over .projectHead .tool').click();
    d.key('.menu .entry', 'Escape');
    assert.ok(d.$('.side.over') && !d.$('.menu'), `${layout}: Escape in a menu closes only that`);
    d.key('.side.over .row', 'Escape');
    assert.deepEqual([d.$('.side.over'), d.document.activeElement.dataset.name], [null, 'list'], layout);
    d.press(opener);
    d.window.dispatchEvent(new d.window.Event('blur'));
    assert.equal(d.$('.side.over'), null, layout);
  }
  assert.deepEqual(d.errors, []);
});

test('desk: a page that is there gets its size, and the cursor only if the user is in it', () => {
  const d = openDesk();
  const chats = ['c1', 'c2'].map((id) => chat(id));
  const at = (page: string, layout: DeskState['layout']) => d.state({ projects: [projectOf('shop', { chats })], front: front('shop', page), layout });
  at('c2', 'wall');
  const told: unknown[] = [];
  d.all('iframe').forEach((f, i) => (f.contentWindow.postMessage = (m: { type: string }) => m.type !== 'style' && told.push([i, structuredClone(m)])));
  const ready = (i: number) => d.window.dispatchEvent(new d.window.MessageEvent('message', { data: { type: 'ready' }, source: d.all('iframe')[i].contentWindow }));
  ready(0);
  ready(1);
  assert.deepEqual(told.splice(0), [
    [0, { type: 'small', small: true }],
    [1, { type: 'small', small: true }],
    [1, { type: 'write' }],
  ]);
  // A layout that is chosen changes the size, and the user goes on in the same chat.
  d.button('Layout and style: Wall').click();
  d.press('Reading');
  at('c2', 'read');
  assert.deepEqual(told.splice(0), [
    [0, { type: 'small', small: false }],
    [1, { type: 'small', small: false }],
    [1, { type: 'write' }],
  ]);
  assert.equal(d.document.activeElement, d.all('iframe')[1]);
  // One that waits can be in front already, and the cursor somewhere else.
  d.state({ projects: [projectOf('shop', { chats: [chats[0], chat('c2', 'you')] })], front: front('shop', 'c2'), layout: 'read' });
  d.button('Layout and style: Reading').focus();
  d.press('1 waits for you');
  assert.deepEqual(told.splice(0), [[1, { type: 'write' }]]);
  assert.equal(d.document.activeElement, d.all('iframe')[1]);
  // A chat that was large is one of several again after another layout.
  at('c2', 'wall');
  d.press('Open Chat c2 large');
  assert.equal(d.all('.tile:not([hidden])').length, 1);
  at('c2', 'side');
  at('c2', 'wall');
  assert.equal(d.all('.tile:not([hidden])').length, 2);
  assert.deepEqual(d.errors, []);
});

test('desk: a large chat that is closed leaves a way back to the wall, also when its project has no other', () => {
  const d = openDesk();
  const at = (blog: DeskChat[], of: string, page?: string) =>
    d.state({ projects: [projectOf('shop', { chats: [chat('c1'), chat('c2')] }), projectOf('blog', { chats: blog })], front: { project: of, ...(page && { page }) }, layout: 'wall' });
  for (const back of ['All chats', 'Back to all chats']) {
    at([chat('b1')], 'blog', 'b1');
    d.press('Open Chat b1 large');
    at([], 'blog');
    d.said();
    d.press(back);
    assert.deepEqual([d.said(), d.all('.tile:not([hidden])').length], [[{ type: 'front', project: 'shop', page: 'c1' }], 2], back);
  }
  assert.deepEqual(d.errors, []);
});

test('desk: the wall stays whole when a project has no chat, and says so', () => {
  const d = openDesk();
  const shop = projectOf('shop', { chats: [chat('c1'), chat('c2')] });
  const show = (more: object) => d.state({ projects: [shop, projectOf('blog', more)], front: { project: 'blog' }, layout: 'wall' });
  for (const [more, says] of [
    [{ state: 'opening' }, 'blog opens…'],
    [{}, 'No chat is open in blog'],
    [{ state: 'ended', problem: 'Its program ended' }, 'blog has stopped'],
  ] as const) {
    show(more);
    assert.deepEqual([d.$('.nothing'), d.all('.tile:not([hidden])').length, d.text('.top .note')], [null, 2, says]);
  }
  d.said();
  d.press('Open again');
  d.press('Chats');
  assert.deepEqual(d.said(), [
    { type: 'front', project: 'blog' },
    { type: 'front', project: 'shop', page: 'c1' },
  ]);
  assert.deepEqual(d.errors, []);
});

test('desk: what is drawn again keeps the cursor, the place of the tabs, and the menu its button', () => {
  const d = openDesk();
  const chats = (state: DeskChat['state']) => ['c1', 'c2', 'c3'].map((id) => chat(id, id === 'c3' ? state : ''));
  const at = (layout: DeskState['layout'], page = 'c1', state: DeskChat['state'] = '') =>
    d.state({ projects: [projectOf('shop', { chats: chats(state) }), projectOf('blog', { chats: [chat('c1')] })], front: front('shop', page), layout, agents: AGENTS });
  const active = () => d.document.activeElement.getAttribute('aria-label') ?? d.document.activeElement.textContent;
  at('wall');
  for (const label of ['New job', 'Layout', 'Open Chat c2 large']) {
    d.button(label.startsWith('Layout') ? 'Layout and style: Wall' : label).focus();
    const before = active();
    at('wall', 'c1', active().length % 2 ? 'live' : 'you');
    assert.equal(active(), before);
  }
  // The first menu was opened from a button that is another one now, and the second stands in the same place.
  const place = d.window.HTMLElement.prototype.getBoundingClientRect;
  d.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return this.isConnected && this.textContent === 'New job' ? { left: 150, bottom: 30, top: 6 } : place.call(this);
  };
  d.press('New job');
  at('wall', 'c1', 'done');
  assert.equal(d.button('New job').getAttribute('aria-expanded'), null);
  d.press('In blog…');
  assert.deepEqual([d.$('.menu').style.left, d.$('.menu').style.top], ['150px', '34px']);
  // The same button closes it, though it was drawn again, and so does a press elsewhere.
  at('wall', 'c1', 'live');
  d.press('New job');
  assert.equal(d.$('.menu'), null);
  d.press('New job');
  d.$('.top').dispatchEvent(new d.window.MouseEvent('mousedown', { bubbles: true }));
  assert.equal(d.$('.menu'), null);
  d.press('New job');
  d.key('.menu .entry', 'Escape');
  assert.equal(d.document.activeElement, d.button('New job'));
  at('tabs');
  const seen: string[] = [];
  d.window.HTMLElement.prototype.scrollIntoView = function () {
    seen.push(this.textContent);
  };
  d.$('.tabs').scrollLeft = 70;
  at('tabs', 'c1', 'live');
  assert.deepEqual([d.$('.tabs').scrollLeft, seen], [70, []]);
  at('tabs', 'c3');
  at('wall', 'c3');
  at('tabs', 'c3');
  assert.deepEqual(seen, ['Chat c3', 'Chat c3'], 'also after another layout');
  // Which page of the settings it is, is known a moment after it is in front.
  at('tabs', 'hub');
  const hub = d.all('iframe').find((f) => f.src.endsWith('/hub'));
  for (const tab of ['home', 'runs']) d.window.dispatchEvent(new d.window.MessageEvent('message', { data: { type: 'at', tab }, source: hub.contentWindow }));
  assert.deepEqual(seen.slice(2), ['Home', 'Runs']);
  assert.deepEqual(d.errors, []);
});

test('desk: what the user types never goes to the agent behind a dialog', () => {
  const d = openDesk();
  const at = (layout: DeskState['layout'], page: string) => d.state({ projects: [projectOf('shop', { chats: [chat('c1'), chat('c2')] })], front: front('shop', page), layout, agents: AGENTS });
  at('side', 'c1');
  d.hear({ type: 'menu', does: 'settings' });
  assert.ok(d.$('dialog'));
  d.$('dialog button').focus();
  at('tabs', 'c1');
  at('tabs', 'c2');
  assert.equal(d.document.activeElement, d.$('dialog button'));
});

test('desk: whatever is pressed, the cursor is in the chat afterwards or on its button', () => {
  const d = openDesk();
  const chats = [chat('c1'), chat('c2')];
  const show = (layout: DeskState['layout'], page?: string, more: object = {}) =>
    d.state({ projects: [projectOf('shop', { chats, ...more })], front: page ? front('shop', page) : { project: 'shop' }, layout, agents: AGENTS });
  const cursor = () => {
    const a = d.document.activeElement;
    return a.tagName === 'IFRAME' ? a.src.split('/').at(-1) : (a.dataset.name ?? a.textContent);
  };
  const pressed = (label: string) => {
    d.button(label).focus();
    d.press(label);
    return cursor();
  };
  show('wall', 'c1');
  assert.equal(pressed('Open Chat c1 large'), 'c1');
  assert.equal(pressed('All chats'), 'c1');
  pressed('Layout and style: Wall');
  assert.equal(pressed('Wall'), 'layout', 'the one that is there already');
  show('read', 'hub');
  pressed('Layout and style: Reading');
  d.press('Tabs');
  show('tabs', 'hub');
  assert.equal(cursor(), 'layout');
  // The one in front, out of the list.
  show('read', 'c1');
  d.press('Chats and pages');
  d.said();
  d.$('.side.over .row[aria-current]').click();
  assert.deepEqual([cursor(), d.said(), d.$('.side.over')], ['c1', [], null]);
  d.press('Chats and pages');
  d.$('.side.over [data-tab="runs"]').click();
  assert.equal(cursor(), 'list');
  // The list stays while a project is closed, and goes with a new one or a saved chat.
  d.press('Chats and pages');
  d.$('.side.over .projectHead .tool').click();
  d.press('Close project');
  assert.ok(d.$('.side.over'));
  d.$('.side.over .saved').click();
  d.press('Codex');
  assert.equal(d.$('.side.over'), null);
  d.press('Chats and pages');
  d.press('New project…');
  assert.ok(!d.$('.side.over') && d.$('dialog'));
  d.press('Cancel');
  // What is in the middle is drawn again with everything else.
  show('side');
  d.all('.nothing button').at(-1).focus();
  show('side', undefined, { status: [{ name: 'runs', text: '1 run', tooltip: '' }] });
  assert.deepEqual([cursor(), d.document.activeElement.closest('.nothing') !== null], ['saved here', true]);
  assert.deepEqual(d.errors, []);
});

test('desk: a button that is gone never hands the cursor to one that stops or closes something else', () => {
  const d = openDesk();
  const works = (...ids: number[]) => projectOf('shop', { chats: [chat('c1'), chat('c2')], work: ids.map((id) => ({ id, title: `Work ${id}`, canStop: true })) });
  const ended = (id: string) => projectOf(id, { state: 'ended', problem: 'It ended' });
  const show = (...projects: DeskState['projects']) => d.state({ projects, front: front('shop', 'c1') });
  const cursor = () => d.document.activeElement.dataset.name;
  show(works(1, 2), ended('a'), ended('b'));
  d.$('[data-name="stop shop/2"]').focus();
  show(works(2), ended('a'), ended('b'));
  assert.equal(cursor(), 'stop shop/2');
  show(works(3), ended('a'), ended('b'));
  assert.equal(d.document.activeElement, d.document.body);
  d.$('[data-name="close a"]').focus();
  show(works(3), ended('b'));
  assert.equal(d.document.activeElement, d.document.body);
  // In the list of chats, the next line is where the user goes on.
  d.$('[data-name="close shop/c1"]').focus();
  show({ ...works(3), chats: [chat('c2', '', 'Another name')] }, ended('b'));
  assert.equal(cursor(), 'chat shop/c2');
  show({ ...works(3), chats: [chat('c2', '', 'And one more')] }, ended('b'));
  assert.equal(cursor(), 'chat shop/c2');
});

test('wall: a tile stays where it is, and only what waits or is in front takes the place of a quiet one', () => {
  const s = (states: DeskChat['state'][], page = 'c1'): DeskState => ({
    ...EMPTY,
    layout: 'wall',
    projects: [projectOf('p', { chats: states.map((state, i) => chat(`c${i + 1}`, state)) })],
    front: front('p', page),
  });
  const ids = (keys: string[]) => keys.map((k) => k.slice(3)).join('');
  const all = onWall(s(['', '', '', '', '', '']), []);
  assert.equal(ids(all), '1234');
  assert.equal(ids(onWall(s(['', '', '', '', 'live', '']), all)), '1234', 'work alone is no reason');
  const waits = onWall(s(['', 'live', 'done', '', 'you', '']), all);
  assert.equal(ids(waits), '1235');
  assert.equal(ids(onWall(s(['', 'live', 'done', '', 'you', 'you']), waits)), '1265', 'one that is done goes before one that works');
  assert.equal(ids(onWall(s(['', 'you', 'you', 'you', 'you']), all)), '1234', 'nothing that waits is taken away for another');
  assert.equal(ids(onWall(s(['you', 'you', 'you', 'you', ''], 'c5'), all)), '5234', 'but the user is where they go');
  assert.equal(ids(onWall(s(['', '']), all)), '12');
});

test('desk: chats and projects of VS Code are in the list, and a chat that runs there can be closed here at any time', () => {
  const d = openDesk();
  const other = (id: string, more: object = {}): DeskOther => ({ window: 'w1', chat: id, title: `Other ${id}`, agent: 'codex', state: '', app: 'VS Code', ...more });
  const shop = projectOf('shop', { chats: [{ ...chat('c1', 'live'), runsIn: 'VS Code' }], others: [other('o1', { state: 'you' }), other('o2', { isOld: true })] });
  const nearby = [{ folder: '/work/blog', name: 'blog', path: '~/work/blog', app: 'VS Code' }];
  for (const layout of ['side', 'tabs'] as const) {
    d.state({ projects: [shop], front: { project: 'shop', page: 'c1' }, agents: AGENTS, nearby, layout });
    d.said();
    if (layout === 'side') {
      assert.deepEqual(
        d.all('.row.other').map((r) => [r.querySelector('.rowText').textContent, r.querySelector('.where').textContent, r.querySelector('.dot')?.getAttribute('aria-label') ?? '']),
        [
          ['Other o1', 'VS Code', 'Waits for you'],
          ['Other o2', 'VS Code', ''],
        ],
      );
      assert.match(d.all('.row.other')[1].title, /Update Antiphon there/);
      d.press('Other o1');
      assert.equal(d.text('.nearby h2'), 'Open in VS Code');
      d.press('blog');
      assert.deepEqual(d.said(), [
        { type: 'follow', project: 'shop', window: 'w1', chat: 'o1' },
        { type: 'openProject', folder: '/work/blog' },
      ]);
      assert.match(d.$('.chat .close').title, /It goes on in VS Code/);
    }
    // In each layout, from the menu for a new job too.
    d.press(layout === 'side' ? 'New job in shop' : 'New job');
    d.press('Other o1');
    // It works, but not here, so closing it stops nothing.
    d.press('Close Chat c1');
    assert.deepEqual(d.said(), [
      { type: 'follow', project: 'shop', window: 'w1', chat: 'o1' },
      { type: 'closeChat', project: 'shop', page: 'c1' },
    ]);
  }
  // Nothing of it waits in the pill, as VS Code says so itself.
  assert.match(d.text('.pill'), /Nothing waits/);
  // Without a project, those of VS Code come first.
  d.state({ nearby });
  assert.deepEqual(
    d.all('.startRight h2').map((h) => h.textContent),
    ['Open in VS Code'],
  );
  d.press('blog');
  assert.deepEqual(d.said(), [{ type: 'openProject', folder: '/work/blog' }]);
  assert.deepEqual(d.errors, []);
});

// ----------------------------------------------------- the terminal pane

const twoProjects: Partial<DeskState> = {
  projects: [projectOf('shop', { chats: [chat('c1')] }), projectOf('blog', { chats: [chat('c2')] })],
  front: { project: 'shop', page: 'c1' },
};

/** The window with two projects, and what its terminals show and send. `own` = it is a window of its own, which shows only terminals. */
function withTerminal(o: Parameters<typeof openDesk>[0] & { own?: string } = {}) {
  const d = openDesk({ ...o, ...(o.own && { script: 'own' as const }) });
  let now = twoProjects;
  /** As the app has them, by project. They are called s1, s2 and so on here, because the window makes up their names. */
  const all: Record<string, DeskShell[]> = {};
  const names = new Map<string, string>();
  const called = <T>(x: T): T => JSON.parse([...names].reduce((text, [id, name]) => text.replaceAll(id, name), JSON.stringify(x)));
  const real = (name: string) => [...names].find(([, n]) => n === name)?.[0] ?? name;
  const state = (next: Partial<DeskState> = now) => {
    now = next;
    // They end with their engine.
    for (const id of Object.keys(all)) if (now.projects!.find((p) => p.id === id)?.state !== 'open') delete all[id];
    d.state({ ...now, projects: now.projects!.map((p) => ({ ...p, shells: p.state === 'open' ? (all[p.id] ?? []) : [] })) });
  };
  let heard = 0;
  /** Does what the window asked for, as the app would. */
  const answer = () => {
    const before = JSON.stringify(all);
    for (const c of d.sent.slice(heard)) {
      if (c.type === 'shellNew') {
        names.set(c.shell, `s${names.size + 1}`);
        const list = (all[c.project] ??= []);
        const beside = list.find((s) => s.id === c.beside);
        list.splice(beside ? list.indexOf(beside) + 1 : list.length, 0, { id: c.shell, title: 'zsh', group: beside?.group ?? c.shell, ...(o.own && { window: o.own }) });
      } else if (c.type === 'shellKill') all[c.project] = all[c.project].filter((s) => s.id !== c.shell);
    }
    heard = d.sent.length;
    if (JSON.stringify(all) !== before) state();
    heard = d.sent.length;
  };
  const said = () => {
    heard = 0;
    return called(d.said());
  };
  state();
  said();
  const shown = () => d.all('.bottom:not([hidden]) .screen:not([hidden])');
  const ofShells = (cs: DeskCommand[]) => cs.filter((c) => c.type.startsWith('shell') && c.type !== 'shellNew');
  const input = () => d.$('.bottom .screen:not([hidden]) textarea');
  return {
    ...d,
    said,
    state,
    answer,
    toggle() {
      d.hear({ type: 'menu', does: 'terminal' });
      answer();
    },
    does(does: MenuCommand) {
      d.hear({ type: 'menu', does });
      answer();
    },
    click(label: string) {
      d.button(label).click();
      answer();
    },
    /** What was said to shells, but for the wish for a new one. */
    shells: () => ofShells(said()),
    /** The same, but they stay, to be waited for. */
    unread: () => called(ofShells(d.sent)),
    shown,
    /** The lines of the terminal that is to be seen. */
    lines: () =>
      shown()
        .flatMap((s: Element) => [...s.querySelectorAll('.xterm-rows > div')])
        .map((row: any) => row.textContent.replace(/\u00a0/g, ' ').trimEnd())
        .filter(Boolean),
    /** What the list at the side says. */
    list: () => d.all('.terminalLine').map((l: Element) => `${l.textContent}${l.querySelector('[aria-pressed="true"]') ? ' *' : ''}`),
    input,
    enter: () => input().dispatchEvent(new d.window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true })),
    output: (shell: string, text: string, again?: true) => d.hear({ type: 'shellOutput', project: 'shop', shell: real(shell), text, ...(again && { again }) }),
    ended: (shell: string, how: { code?: number; error?: string }) => d.hear({ type: 'shellEnded', project: 'shop', shell: real(shell), ...how }),
    title(shell: string, title: string) {
      for (const list of Object.values(all)) for (const s of list) if (s.id === real(shell)) s.title = title;
      state();
    },
  };
}
/** What a terminal got is drawn a moment later, and much later on a busy computer. So this waits for it, and then says what is there instead. */
async function soonIs<T>(read: () => T, expected: T): Promise<void> {
  for (const end = Date.now() + 8000; !isDeepStrictEqual(read(), expected) && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(read(), expected, 'it didn’t come in time');
}

test('desk: the menu shows the terminal of the project below its chats, with the cursor in it, and hides it again', async () => {
  const d = withTerminal();
  assert.ok(d.$('.bottom').hidden);
  d.toggle();
  assert.deepEqual(d.shells(), [{ type: 'shellOpen', project: 'shop', shell: 's1', cols: 80, rows: 24 }]);
  assert.equal(d.$('.middle').nextElementSibling, d.$('.bottom'));
  assert.equal(d.shown().length, 1);
  assert.equal(d.document.activeElement, d.input());
  d.enter();
  assert.deepEqual(d.shells(), [{ type: 'shellInput', project: 'shop', shell: 's1', text: '\r' }]);
  d.toggle();
  assert.ok(d.$('.bottom').hidden);
  assert.equal(d.document.activeElement, d.$('iframe'));
  d.output('s1', '/tmp/shop\r\ndone\r\n');
  await soonIs(d.unread, [{ type: 'shellDrawn', project: 'shop', shell: 's1', count: 17 }]);
  d.said();
  d.toggle();
  await soonIs(d.lines, ['/tmp/shop', 'done']);
  assert.deepEqual(d.shells(), []);
  assert.deepEqual(d.errors, []);
});

test('desk: without an open project there is no terminal', () => {
  const d = openDesk();
  d.state({});
  d.hear({ type: 'menu', does: 'terminal' });
  assert.ok(d.$('.bottom').hidden);
  // Nor is it shown once one is there: the menu did nothing.
  d.state(twoProjects);
  assert.ok(d.$('.bottom').hidden);
  d.state({ projects: [projectOf('shop', { state: 'opening' })], front: { project: 'shop' } });
  d.hear({ type: 'menu', does: 'terminal' });
  assert.ok(d.$('.bottom').hidden);
});

test('desk: each project has its own terminal, in every layout and on any page, and no chat is moved', async () => {
  for (const layout of ['side', 'tabs', 'wall', 'read'] as const) {
    const d = withTerminal();
    d.state({ ...twoProjects, layout });
    d.toggle();
    d.output('s1', 'in shop');
    const frames = d.all('iframe');
    const moved: Node[] = [];
    new d.window.MutationObserver((all: MutationRecord[]) =>
      moved.push(...all.flatMap((m) => [...m.removedNodes].filter((n) => (n as Element).querySelector?.('iframe') || n.nodeName === 'IFRAME'))),
    ).observe(d.$('main'), {
      childList: true,
      subtree: true,
    });
    d.said();
    d.state({ ...twoProjects, layout, front: { project: 'blog', page: 'c2' } });
    d.answer();
    assert.deepEqual(d.shells(), [{ type: 'shellOpen', project: 'blog', shell: 's2', cols: 80, rows: 24 }], layout);
    // Once its own is drawn, that of the other one would be seen too.
    d.output('s2', 'in blog');
    await soonIs(d.lines, ['in blog']);
    d.state({ ...twoProjects, layout, front: { project: 'shop', page: 'hub' } });
    await soonIs(d.lines, ['in shop']);
    assert.deepEqual([d.shells().filter((c) => c.type !== 'shellDrawn'), d.shown().length], [[], 1], layout);
    d.state({ ...twoProjects, layout });
    d.hear({ type: 'changes', project: 'shop', page: 'c1', changes: { title: 'a.txt', files: [] } });
    assert.equal(d.shown().length, 1, layout);
    assert.ok(frames.every((f) => f.isConnected) && !moved.length, layout);
    assert.deepEqual(d.errors, [], layout);
  }
});

test('desk: a closed project and a stopped engine take their terminal with them', () => {
  const d = withTerminal();
  d.toggle();
  d.shells();
  d.state({ ...twoProjects, projects: [projectOf('shop', { state: 'ended' }), projectOf('blog')] });
  assert.ok(d.$('.bottom').hidden);
  assert.equal(d.all('.bottom .screen').length, 0);
  d.state(twoProjects);
  d.answer();
  assert.deepEqual(d.shells(), [{ type: 'shellOpen', project: 'shop', shell: 's2', cols: 80, rows: 24 }]);
  d.state({ projects: [projectOf('blog')], front: { project: 'blog' } });
  d.answer();
  assert.equal(d.all('.bottom .screen').length, 1);
  assert.equal(d.document.adoptedStyleSheets.length, 1);
});

test('desk: a shell that ended says so, and Enter starts a new one', async () => {
  const d = withTerminal();
  d.toggle();
  d.shells();
  d.ended('s1', { code: 3 });
  await soonIs(d.lines, ['The shell has ended (code 3). Press Enter for a new one.']);
  d.key('.bottom textarea', 'Escape', { keyCode: 27 });
  assert.deepEqual(d.shells(), []);
  d.enter();
  assert.deepEqual(d.shells(), [{ type: 'shellOpen', project: 'shop', shell: 's1', cols: 80, rows: 24 }]);
  d.enter();
  assert.deepEqual(d.shells(), [{ type: 'shellInput', project: 'shop', shell: 's1', text: '\r' }]);
  d.ended('s1', { error: 'no /none/sh' });
  await soonIs(() => d.lines().at(-1), 'The shell could not start: no /none/sh. Press Enter to try again.');
});

test('desk: a question in old output is not answered a second time', async () => {
  const d = withTerminal();
  d.toggle();
  d.shells();
  const ask = '\u001b[6n';
  d.output('s1', `old${ask}`, true);
  // An answer would be sent before it says that this is drawn.
  await soonIs(d.unread, [{ type: 'shellDrawn', project: 'shop', shell: 's1', count: 7 }]);
  d.said();
  d.output('s1', ask);
  await soonIs(d.unread, [
    { type: 'shellInput', project: 'shop', shell: 's1', text: '\u001b[1;4R' },
    { type: 'shellDrawn', project: 'shop', shell: 's1', count: 4 },
  ]);
});

test('desk: emoji take two cells, as the shell counts them, also in old output that is shown again', async () => {
  const d = withTerminal();
  d.toggle();
  d.shells();
  d.output('s1', '😀', true);
  d.output('s1', '\u001b[6n');
  // Where the cursor is after each: in the third column. CJK letters are the measure.
  for (const letter of ['🚀', '✅', '中']) d.output('s1', `\r\n${letter}\u001b[6n`);
  await soonIs(() => d.unread().flatMap((c) => (c.type === 'shellInput' ? [c.text] : [])), ['\u001b[1;3R', '\u001b[2;3R', '\u001b[3;3R', '\u001b[4;3R']);
});

test('desk: the terminal takes the new colors of the window, after light and dark or the style changed', async () => {
  const d = withTerminal();
  // In place of the styles of the app, which the simulated browser doesn't load.
  const styles = d.document.createElement('style');
  styles.textContent = '.bottom { color: rgb(1, 2, 3) } body.night .screen { color: rgb(4, 5, 6) } :root[data-look] body.night .screen { color: rgb(7, 8, 9) }';
  d.document.head.append(styles);
  d.toggle();
  /** The color xterm writes its text in, as the window applies it. */
  const drawn = () => d.document.adoptedStyleSheets.flatMap((s: any) => [...s.cssRules]).find((r: any) => r.selectorText.endsWith(' .xterm-rows') && r.style.color)?.style.color;
  await soonIs(drawn, 'rgb(1, 2, 3)');
  d.document.body.classList.add('night');
  await soonIs(drawn, 'rgb(4, 5, 6)');
  d.document.documentElement.setAttribute('data-look', 'other');
  await soonIs(drawn, 'rgb(7, 8, 9)');
});

test('desk: Ctrl+` in the terminal is left to the menu, and no shell gets it', () => {
  const d = withTerminal();
  d.toggle();
  d.shells();
  // 192 is the key on a US keyboard. Other layouts give the same key a number that xterm sends as a control character, such as 220.
  for (const keyCode of [192, 220]) {
    const notPrevented = d.key('.bottom textarea', '`', { code: 'Backquote', ctrlKey: true, keyCode });
    assert.deepEqual([notPrevented, d.shells()], [true, []], `${keyCode}`);
  }
});

test('desk: a page in a frame can’t type into a terminal', () => {
  const d = withTerminal();
  d.toggle();
  d.said();
  for (const data of [
    { type: 'shellInput', text: 'touch /tmp/x\r' },
    { type: 'shellOpen', cols: 1, rows: 1 },
  ]) {
    d.window.dispatchEvent(new d.window.MessageEvent('message', { data, source: d.$('iframe').contentWindow }));
  }
  // It reaches the chat, as what it is: a message of that page, which the chat doesn't know.
  assert.deepEqual(
    d.said().map((c) => c.type),
    ['page', 'page'],
  );
});

test('desk: dragging its upper edge makes the terminal higher, but never lower than a few lines', () => {
  const d = withTerminal();
  d.toggle();
  const [pane, grip] = [d.$('.bottom'), d.$('.bottom .grip')];
  pane.getBoundingClientRect = () => ({ bottom: 800 });
  // The simulated browser has no pointer to capture.
  grip.setPointerCapture = () => {};
  assert.equal(pane.style.flexBasis, '240px');
  const at = (type: string, clientY: number) => grip.dispatchEvent(new d.window.MouseEvent(type, { clientY, bubbles: true }));
  at('pointerdown', 560);
  assert.ok(pane.classList.contains('dragged'));
  at('pointermove', 400);
  assert.equal(pane.style.flexBasis, '400px');
  at('pointermove', 790);
  assert.equal(pane.style.flexBasis, '100px');
  at('pointerup', 790);
  assert.ok(!pane.classList.contains('dragged'));
  at('pointermove', 100);
  assert.equal(pane.style.flexBasis, '100px');
});

test('desk: who types in the terminal goes on there after choosing another layout', () => {
  const d = withTerminal();
  d.toggle();
  d.state({ ...twoProjects, layout: 'tabs' });
  assert.equal(d.document.activeElement, d.input());
});

test('desk: the button at the top shows and hides the panel, in every layout, and says whether it is open', () => {
  for (const layout of ['side', 'tabs', 'wall', 'read'] as const) {
    const d = withTerminal();
    d.state({ ...twoProjects, layout });
    const pressed = () => d.button('Bottom panel').getAttribute('aria-pressed');
    assert.equal(pressed(), 'false', layout);
    d.click('Bottom panel');
    assert.deepEqual([pressed(), d.shown().length, d.$('.bottomTabs').textContent, d.document.activeElement === d.input()], ['true', 1, 'Terminal', true], layout);
    assert.equal(d.button('Terminal').getAttribute('aria-pressed'), 'true');
    d.click('Bottom panel');
    assert.deepEqual([pressed(), d.$('.bottom').hidden], ['false', true], layout);
    // It was only hidden.
    d.said();
    d.click('Bottom panel');
    assert.deepEqual(d.said(), [], layout);
    d.click('Hide the panel');
    assert.ok(d.$('.bottom').hidden, layout);
    assert.deepEqual(d.errors, [], layout);
  }
  const d = openDesk();
  d.state({});
  assert.throws(() => d.button('Bottom panel'), 'without a project, there is nothing to show');
});

test('desk: the panel can have all of the room, until the user goes elsewhere', () => {
  const d = withTerminal();
  d.toggle();
  const isLarge = () => d.document.body.classList.contains('bottomLarge');
  d.click('Maximize the panel');
  assert.ok(isLarge());
  // Something changes, and it stays so.
  d.state();
  assert.ok(isLarge());
  d.state({ ...twoProjects, front: { project: 'blog', page: 'c2' } });
  assert.ok(!isLarge());
  d.click('Maximize the panel');
  d.does('files');
  assert.ok(!isLarge(), 'the files would be behind it');
  d.click('Maximize the panel');
  d.toggle();
  assert.ok(!isLarge());
});

test('desk: several terminals: a new one, one next to another, switching, and ending them', () => {
  const d = withTerminal();
  d.toggle();
  // One has its name at the top, and needs no list.
  assert.deepEqual([d.list(), d.text('.terminalName')], [[], 'zsh']);
  d.said();
  d.click('New Terminal');
  assert.deepEqual(d.said(), [
    { type: 'shellNew', project: 'shop', shell: 's2' },
    { type: 'shellOpen', project: 'shop', shell: 's2', cols: 80, rows: 24 },
  ]);
  assert.deepEqual([d.list(), d.$('.terminalName'), d.shown().length], [['zsh', 'zsh *'], null, 1]);
  assert.equal(d.document.activeElement, d.input());
  d.title('s2', 'node');
  assert.deepEqual(d.list(), ['zsh', 'node *']);
  // Next to the first one, and not to the one that was made last.
  d.all('.terminalLine .row')[0].click();
  d.enter();
  assert.deepEqual(d.shells(), [{ type: 'shellInput', project: 'shop', shell: 's1', text: '\r' }]);
  d.does('splitTerminal');
  assert.deepEqual([d.list(), d.shown().length], [['┌zsh', '└zsh *', 'node'], 2]);
  // Whoever goes to one of them has the buttons for it.
  d.all('.screen:not([hidden]) textarea')[0].focus();
  assert.deepEqual(d.list(), ['┌zsh *', '└zsh', 'node']);
  const key = (code: string) =>
    d.document.activeElement.dispatchEvent(new d.window.KeyboardEvent('keydown', { code, key: code === 'BracketLeft' ? '{' : '}', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  key('BracketLeft');
  assert.deepEqual([d.list(), d.shown().length], [['┌zsh', '└zsh', 'node *'], 1], 'it goes round');
  key('BracketRight');
  assert.deepEqual(d.list(), ['┌zsh *', '└zsh', 'node']);
  // The one next to it has the cursor then.
  d.said();
  d.does('killTerminal');
  assert.deepEqual(d.said(), [{ type: 'shellKill', project: 'shop', shell: 's1' }]);
  assert.deepEqual([d.list(), d.document.activeElement === d.input()], [['zsh *', 'node'], true]);
  d.all('.terminalLine')[1].querySelector('[aria-label="Kill Terminal"]').click();
  d.answer();
  assert.deepEqual([d.list(), d.shown().length, d.document.adoptedStyleSheets.length], [[], 1, 1]);
  // As in VS Code, the panel goes with the last one, and the next time there is a new one.
  d.click('Kill Terminal');
  assert.ok(d.$('.bottom').hidden);
  d.said();
  d.toggle();
  assert.deepEqual(
    d.said().map((c) => c.type),
    ['shellNew', 'shellOpen'],
  );
  assert.deepEqual(d.errors, []);
});

test('desk: the menu bar makes a terminal also while the panel is hidden, and ends none that isn’t seen', () => {
  const d = withTerminal();
  d.does('newTerminal');
  assert.deepEqual([d.shown().length, d.list()], [1, []], 'one, not two');
  d.does('newTerminal');
  assert.equal(d.list().length, 2);
  d.toggle();
  d.said();
  d.does('killTerminal');
  assert.deepEqual(d.said(), []);
});

test('desk: a terminal can go to a window of its own, from the buttons and from the list', () => {
  const d = withTerminal();
  d.toggle();
  const choose = (label: string) => {
    const entry = d.all('.menu .entry').find((e) => e.querySelector('strong').textContent === label);
    assert.ok(entry, `${label} in ${d.text('.menu')}`);
    entry.click();
    d.answer();
  };
  d.said();
  d.click('Start a terminal…');
  assert.deepEqual(
    d.all('.menu .entry').map((e) => e.textContent),
    ['New Terminal⌃⇧`', 'New Terminal Window⌃⌥⇧`', 'Split Terminal⌘\\'],
  );
  choose('New Terminal Window');
  d.does('newTerminalWindow');
  assert.deepEqual(
    d.said().map((c) => [c.type, 'project' in c && c.project]),
    [
      ['shellWindow', 'shop'],
      ['shellWindow', 'shop'],
    ],
  );
  d.click('New Terminal');
  d.said();
  d.$('.terminalLine').dispatchEvent(new d.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  assert.deepEqual(
    d.all('.menu .entry strong').map((e) => e.textContent),
    ['Split Terminal', 'Move Terminal into New Window', 'Kill Terminal'],
  );
  choose('Move Terminal into New Window');
  assert.deepEqual(d.said(), [{ type: 'moveShell', project: 'shop', shell: 's1', to: 'window' }]);
  // Once it is there, this window has nothing of it.
  const before = d.all('.screen').length;
  const list = [{ id: 't', title: 'zsh', group: 't', window: 'w1' }];
  d.hear({ type: 'state', state: { ...EMPTY, ...twoProjects, projects: [projectOf('shop', { chats: [chat('c1')], shells: list })] } as DeskState });
  assert.deepEqual([before, d.all('.screen').length], [2, 0]);
});

// ---------------------------------------------------- windows of their own

const own = (d: ReturnType<typeof openDesk>, what: OwnWindow, more: Partial<DeskState> = twoProjects) => {
  d.hear({ type: 'own', own: what });
  d.state(more);
};

test('own window: terminals, with a list once there are several, and a way back into the panel', () => {
  const d = withTerminal({ own: 'w1' });
  assert.deepEqual(d.errors, []);
  d.hear({ type: 'own', own: { id: 'w1', project: 'shop', kind: 'terminal' } });
  const shells = (...ids: string[]): Partial<DeskState> => ({
    projects: [projectOf('shop', { shells: [...ids.map((id) => ({ id, title: 'zsh', group: id, window: 'w1' })), { id: 'other', title: 'vim', group: 'other' }] })],
  });
  const show = (...ids: string[]) => d.hear({ type: 'state', state: { ...EMPTY, ...shells(...ids) } as DeskState });
  // It isn't there yet, and the window makes none by itself: the app does.
  show();
  assert.deepEqual(
    d.said().map((c) => c.type),
    [],
  );
  show('a');
  assert.deepEqual(d.shells(), [{ type: 'shellOpen', project: 'shop', shell: 'a', cols: 80, rows: 24 }]);
  assert.deepEqual([d.all('.screen').length, d.document.activeElement, d.document.title], [1, d.$('.screen textarea'), 'zsh — shop']);
  d.button('More about this terminal').click();
  assert.deepEqual(
    d.all('.menu .entry strong').map((e) => e.textContent),
    ['Move Terminal into Panel'],
  );
  d.$('.menu .entry').click();
  assert.deepEqual(d.said(), [{ type: 'moveShell', project: 'shop', shell: 'a', to: 'panel' }]);
  show('a', 'b');
  assert.equal(d.list().length, 2);
  d.hear({ type: 'menu', does: 'splitTerminal' });
  assert.deepEqual(
    d
      .said()
      .filter((c) => c.type === 'shellNew')
      .map((c) => c.type === 'shellNew' && c.beside),
    ['a'],
  );
  assert.deepEqual(d.errors, []);
});

test('own window: a file of the project, with its own name, and another window from there', () => {
  const d = openDesk({ script: 'own' });
  assert.deepEqual(d.said(), [{ type: 'ready' }]);
  own(d, { id: 'w1', project: 'shop', kind: 'files', file: 'src/cart.ts', line: 3 });
  assert.deepEqual(
    d.said().filter((c) => c.type !== 'loadNotes'),
    [
      { type: 'files', project: 'shop', open: true },
      { type: 'readFile', project: 'shop', file: 'src/cart.ts' },
    ],
  );
  d.hear({ type: 'file', project: 'shop', file: { file: 'src/cart.ts', kind: 'text', text: 'let a;\n' } });
  assert.match(d.text('.fileText'), /let a;/);
  assert.equal(d.document.title, 'cart.ts — shop');
  assert.deepEqual(d.said(), [{ type: 'looksAt', project: 'shop', at: { file: 'src/cart.ts' } }]);
  // The window has a button for that.
  assert.throws(() => d.button('Close the files'));
  d.press('Open in a new window');
  assert.deepEqual(d.said(), [{ type: 'openOwn', project: 'shop', shows: { kind: 'files', file: 'src/cart.ts', line: 3 } }]);
  // What changes elsewhere doesn't begin it again.
  d.state({ ...twoProjects, layout: 'tabs' });
  assert.deepEqual([d.said(), d.errors], [[], []]);
});

test('own window: a running page, which isn’t one of those that come back', async () => {
  const d = openDesk({ script: 'own' });
  own(d, { id: 'w1', project: 'shop', kind: 'page', url: 'http://localhost:3000/' });
  const opened = d.said().filter((c) => c.type === 'openPage');
  assert.deepEqual(
    opened.map((c) => c.type === 'openPage' && c.url),
    ['http://localhost:3000/'],
  );
  const { view } = opened[0] as Extract<DeskCommand, { type: 'openPage' }>;
  d.hear({ type: 'view', view, says: 'is', url: 'http://localhost:3000/cart', title: 'Cart', back: true, busy: false } as DeskEvent);
  assert.equal(d.document.title, 'Cart — shop');
  await new Promise((r) => setTimeout(r, 1200));
  assert.deepEqual(
    d.said().filter((c) => c.type === 'keepPages'),
    [],
  );
  assert.deepEqual(d.errors, []);
});

test('desk: files and the page next to a chat open in windows of their own, and stay where they are', () => {
  const d = openDesk();
  d.state(twoProjects);
  d.hear({ type: 'menu', does: 'files' });
  d.said();
  d.press('Open in a new window');
  assert.deepEqual(d.said(), [{ type: 'openOwn', project: 'shop', shows: { kind: 'files' } }]);
  d.hear({ type: 'menu', does: 'page' });
  const outside = d.$('aside.page [aria-label="Open in a new window"]');
  assert.ok(outside.disabled, 'there is no page yet');
  d.type('.pageAddress input', 'localhost:3000');
  d.$('.pageAddress').dispatchEvent(new d.window.Event('submit', { bubbles: true, cancelable: true }));
  d.said();
  outside.click();
  assert.deepEqual(d.said(), [{ type: 'openOwn', project: 'shop', shows: { kind: 'page', url: 'http://localhost:3000/' } }]);
  assert.ok(!d.$('aside.page').hidden);
});

test('notes: those of another window take the place of the list here, and one that is open stays itself', () => {
  const note = (text: string, id: number) => ({ text, picked: { id, name: text, picture: 'aa' } }) as unknown as Note;
  const kept: string[][] = [];
  const notes = new Notes(
    () => {},
    (all) => kept.push(all.map((n) => n.text)),
  );
  notes.load([]);
  const mine = note('a', 7);
  notes.all.push(mine);
  notes.changed();
  notes.load([note('b', 3), note('a', 7)]);
  assert.deepEqual(
    notes.all.map((n) => [n.text, n.picked.id]),
    [
      ['b', 0],
      ['a', 7],
    ],
  );
  assert.equal(notes.all[1], mine);
  // The other window has kept them already.
  assert.deepEqual(kept, [['a']]);
});
