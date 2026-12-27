import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DeskChat, Question } from '@antiphon/shared/desk/messages';
import { openDesk, projectOf } from '../helpers/desk';

// The page in the window of the desktop app, with its real script: the list, the dialogs and the changes.

const chat = (id: string, state: DeskChat['state'] = '', title = `Chat ${id}`): DeskChat => ({ id, title, agent: 'claude', state });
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
    d.all('iframe').map((f) => [f.src, f.hidden]),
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
    d.all('iframe').map((f) => [f.src.slice(-7), f.hidden]),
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
  assert.equal(d.$('.changes'), null);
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
