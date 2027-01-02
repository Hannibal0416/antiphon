import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { PanelCommand, PanelEvent, SentFile } from '@antiphon/shared/panel/messages';
import { VoicePanel } from '../../apps/vscode/src/panel/panel';
import type { SessionMeta, TaskInfo, VoiceState } from '@antiphon/shared/types';
import { otherApp } from '../helpers/app';
import { openPanel } from '../helpers/panel';

function panel(t: TestContext) {
  const p = openPanel();
  t.after(() => {
    p.close();
    assert.deepEqual(p.errors, []);
  });
  p.sent.length = 0;
  return p;
}
const state = (s: VoiceState, active = true): PanelEvent => ({ type: 'state', state: s, active, muted: false, replyMode: 'voice' });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const can = { teams: true, rewind: true, fork: true, background: true, stopTasks: true, claudePanel: true };
const AGENTS = [
  { id: 'claude', name: 'Claude' },
  { id: 'copilot', name: 'Copilot' },
];
const META: SessionMeta = {
  agent: { ...AGENTS[0], can },
  model: 'sonnet',
  modelLabel: 'Sonnet',
  effort: 'high',
  permissionMode: 'ask',
  micMode: 'handsFree',
  models: [
    { value: '', label: 'Default', description: '', efforts: [] },
    { value: 'sonnet', label: 'Sonnet', description: 'Fast', efforts: ['low', 'high'] },
  ],
  commands: [
    { name: 'compact', description: 'Summarize', hint: '' },
    { name: 'review', description: 'Review a PR', hint: '<pr>' },
  ],
};

test('shows messages, formatted replies and errors', async (t) => {
  const p = panel(t);
  p.post({ type: 'user', text: 'hi <b>there</b>', id: 'aa' }, { type: 'assistantText', text: '\n\n**bo' }, { type: 'assistantText', text: 'ld**' });
  await wait(80);
  assert.equal(p.text('.msg.user .body'), 'hi <b>there</b>');
  assert.equal(p.text('.msg.assistant strong'), 'bold');
  assert.ok(p.$('.msg.assistant.streaming'));
  p.post({ type: 'assistantEnd', error: 'too bad' }, { type: 'info', text: 'by the way' });
  assert.ok(!p.$('.streaming'));
  assert.deepEqual(
    p.all('.note').map((n) => n.textContent),
    ['⚠ too bad', 'by the way'],
  );
  p.post({ type: 'info', text: '/look is waiting for you: a job', runs: true });
  (p.$('.note button') as HTMLButtonElement).click();
  assert.deepEqual(p.sent.at(-1), { type: 'openHub', tab: 'runs' }, 'news of a run leads to it');
});

test('further up, a button leads to the end and shows that something new came', async (t) => {
  const p = openPanel();
  t.after(() => p.close());
  const log = p.$('#log');
  const button = p.$('#toEnd');
  // The simulated browser has no sizes: each message is 100 high.
  let height = 300;
  Object.defineProperty(log, 'clientHeight', { get: () => height });
  Object.defineProperty(log, 'scrollHeight', { get: () => Math.max(height, log.querySelectorAll('.msg').length * 100) });
  const scrollTo = (top: number) => {
    log.scrollTop = top;
    log.dispatchEvent(new p.window.Event('scroll'));
  };
  const says = (text: string) => p.post({ type: 'assistantText', text }, { type: 'assistantEnd' });
  for (let i = 0; i < 6; i++) says(`Reply ${i}`);
  assert.deepEqual([button.hidden, log.scrollTop], [true, 600], 'follows');

  // A question below takes some room, which is no scrolling.
  height = 150;
  p.window.resized();
  says('More');
  assert.deepEqual([button.hidden, log.scrollTop], [true, 700]);

  // Another page is in front, and this one gets messages. When it is seen again, the browser puts it where it was.
  height = 0;
  says('Meanwhile');
  height = 150;
  scrollTo(500);
  assert.deepEqual([button.hidden, log.scrollTop], [true, 800]);
  height = 0;
  says('And again');
  height = 150;
  p.window.seen();
  assert.deepEqual([button.hidden, log.scrollTop], [true, 900]);

  scrollTo(100);
  assert.deepEqual([button.hidden, button.className, button.title], [false, '', 'Go to the latest message']);
  says('News');
  assert.deepEqual([button.className, button.getAttribute('aria-label'), log.scrollTop], ['news', 'New messages. Go to the latest one', 100], 'stays where you read');
  button.click();
  assert.deepEqual([button.hidden, button.className, log.scrollTop], [true, '', 1000]);

  log.scrollTop = 300;
  says('Right after');
  assert.deepEqual([button.className, log.scrollTop], ['news', 300], 'before the browser says that you scrolled');
  button.click();

  // The rest of a reply that began before.
  p.post({ type: 'assistantText', text: 'It' });
  scrollTo(0);
  p.post({ type: 'assistantText', text: ' goes on' }, { type: 'assistantEnd' });
  assert.equal(button.className, 'news');
  scrollTo(1050);
  assert.equal(button.hidden, true, 'scrolled there by hand');
  scrollTo(0);
  assert.equal(button.className, '', 'seen by now');
  p.post({ type: 'user', text: 'Hi', id: 'u' });
  assert.deepEqual([button.hidden, log.scrollTop], [true, 1300], 'your own message is shown');
  scrollTo(0);
  p.post({ type: 'clear' });
  assert.equal(button.hidden, true);
  assert.deepEqual(p.errors, []);
});

test('Esc twice opens the list to rewind, but not if it closed something, came late or the agent can not', async (t) => {
  const p = panel(t);
  const rewinds = () => p.sent.splice(0).filter((m) => m.type === 'rewind');
  p.key('Escape');
  assert.deepEqual(rewinds(), []);
  p.key('Escape');
  assert.deepEqual(rewinds(), [{ type: 'rewind' }]);
  p.key('Escape');
  assert.deepEqual(rewinds(), [], 'a third one does not count with the second');
  p.key('a');
  p.key('Escape');
  p.type('/');
  p.key('Escape'); // closes the menu
  p.key('Escape');
  assert.deepEqual(rewinds(), []);
  await new Promise((r) => setTimeout(r, 850));
  p.key('Escape');
  assert.deepEqual(rewinds(), []);
  p.$('#mapDialog').setAttribute('open', '');
  p.key('Escape');
  p.$('#mapDialog').removeAttribute('open');
  p.key('Escape');
  assert.deepEqual(rewinds(), []);
  p.post({ type: 'meta', meta: { ...META, agent: { ...META.agent, can: { ...can, rewind: false } } } });
  p.key('Escape');
  assert.deepEqual(rewinds(), []);
});

test('messages Claude has received can be rewound to', (t) => {
  const p = panel(t);
  p.post({ type: 'user', text: 'one', id: 'aa' }, { type: 'sent', id: 'aa' }, { type: 'user', text: 'yes', id: 'bb' }, { type: 'history', role: 'user', text: 'old', id: 'cc' });
  assert.equal(p.all('.rewind').length, 2);
  p.click('[data-id=cc] .rewind');
  assert.deepEqual(p.sent, [{ type: 'rewind', id: 'cc' }]);
  p.post({ type: 'clear' }, { type: 'setInput', text: 'edit me' });
  assert.equal(p.all('.msg').length, 0);
  assert.ok(p.$('.hint'));
  assert.equal(p.$('#input').value, 'edit me');
});

test('a running command shows its output and can be moved or stopped', (t) => {
  const p = panel(t);
  const out = { type: 'toolOutput', id: '1', truncated: false } as const;
  p.post({ type: 'tool', id: '1', name: 'Bash', summary: 'npm test', title: 'Run the tests' });
  p.post({ ...out, text: 'PASS 1', background: false });
  assert.equal(p.$('.toolCall').open, true);
  assert.equal(p.text('.commandLine'), 'npm test');
  p.button('Run in background').click();
  p.post({ ...out, text: 'PASS 1\nPASS 2', background: true });
  p.button('Stop').click();
  assert.deepEqual(p.sent, [
    { type: 'runInBackground', id: '1' },
    { type: 'stopCommand', id: '1' },
  ]);
  p.post({ ...out, text: 'PASS 1\nPASS 2', background: true, done: 'stopped' });
  assert.equal(p.text('.result'), 'PASS 1\nPASS 2');
  assert.equal(p.text('.toolActions'), 'Stopped');
  assert.ok(p.$('.toolCall.failed') && !p.$('.toolCall.running'));
});

test('a finished edit shows its diff', (t) => {
  const p = panel(t);
  p.post(
    { type: 'tool', id: '2', name: 'Edit', summary: '/x/a.ts', title: '' },
    { type: 'toolResult', id: '2', text: '', isError: false, file: '/x/a.ts', diff: [' a', '-b', '+c', '+d'] },
    { type: 'changes', count: 2 },
  );
  assert.equal(p.text('.plus') + p.text('.minus'), '+2−1');
  assert.equal(p.all('.diff .added').length, 2);
  p.click('.openFile');
  p.button('2 files changed').click();
  assert.deepEqual(p.sent, [{ type: 'openFile', path: '/x/a.ts' }, { type: 'showChanges' }]);
});

test('a finished edit of a Markdown file or a web page has a preview in VS Code, and the desktop app shows one by itself', (t) => {
  for (const [inDesktop, file] of [
    [false, '/x/a.md'],
    [false, '/x/a.html'],
    [true, '/x/a.md'],
  ] as const) {
    const p = openPanel({ without: inDesktop ? 'editor' : undefined });
    t.after(() => p.close());
    p.post({ type: 'tool', id: '2', name: 'Edit', summary: file, title: '' }, { type: 'toolResult', id: '2', text: '', isError: false, file, diff: ['+c'] });
    assert.deepEqual(
      p.all('.openFile').map((a: any) => a.textContent),
      inDesktop ? ['Open file'] : ['Open file', 'Preview'],
    );
    p.all('.openFile').at(-1).click();
    assert.deepEqual(p.sent.at(-1), { type: 'openFile', path: file, ...(!inDesktop && { preview: true }) });
  }
});

test('what the agent sees in its browser is a picture that can be made larger', (t) => {
  const p = panel(t);
  p.post({ type: 'picture', data: 'AAAA', address: 'http://localhost:3000/' });
  assert.equal(p.$('.seen img').src, 'data:image/jpeg;base64,AAAA');
  assert.match(p.$('.seen img').alt, /localhost:3000/);
  p.click('.seen button');
  assert.equal(p.$('.seen button').getAttribute('aria-expanded'), 'true');
  assert.match(p.document.querySelector('meta[http-equiv]').content, /img-src data:;/);
});

test('code blocks can be copied', (t) => {
  const p = panel(t);
  p.post({ type: 'history', role: 'assistant', text: '```js\nlet a;\n```', id: 'x' });
  p.click('.copy');
  assert.deepEqual(p.sent, [{ type: 'copy', text: 'let a;\n' }]);
});

test('permission requests', (t) => {
  const p = panel(t);
  p.post({ type: 'ask', ask: { kind: 'permission', id: 7, title: 'Claude wants to edit a.ts.', detail: 'a.ts', always: 'X', diff: true } });
  assert.equal(p.$('#ask').hidden, false);
  for (const b of ['Show changes', "Allow and don't", 'Deny', 'Allow']) p.button(b).click();
  assert.deepEqual(p.sent, [
    { type: 'showEdit', id: 7 },
    { type: 'answerPermission', id: 7, answer: 'always' },
    { type: 'answerPermission', id: 7, answer: 'no' },
    { type: 'answerPermission', id: 7, answer: 'yes' },
  ]);
  p.post({ type: 'ask' });
  assert.equal(p.$('#ask').hidden, true);
});

test('multiple-choice questions', (t) => {
  const p = panel(t);
  const options = [
    { label: 'Red', description: '<b>warm</b>' },
    { label: 'Blue', description: 'cold' },
  ];
  const ask = { kind: 'question', id: 8, number: 1, total: 2, question: 'Which?', header: 'H', options } as const;
  p.post({ type: 'ask', ask: { ...ask, options, multiSelect: false } });
  assert.match(p.text('#ask'), /Question 1 of 2.*1\. Red<b>warm<\/b>/s);
  p.button('2. Blue').click();
  p.button('Skip').click();
  p.post({ type: 'ask', ask: { ...ask, options, id: 9, multiSelect: true } });
  assert.equal(p.button('Submit').disabled, true);
  for (const box of p.all('#ask input')) box.click();
  p.button('Submit').click();
  assert.deepEqual(p.sent, [
    { type: 'answerQuestion', id: 8, answer: 'Blue' },
    { type: 'answerQuestion', id: 8, answer: undefined },
    { type: 'answerQuestion', id: 9, answer: 'Red, Blue' },
  ]);
});

test('sending, and stopping Claude', (t) => {
  const p = panel(t);
  p.post(state('thinking'));
  p.type('  hello ');
  p.key('Enter');
  assert.equal(p.$('#input').value, '');
  p.key('Enter'); // on an empty box this must not interrupt
  p.click('#send');
  p.click('#mic');
  assert.deepEqual(p.sent, [{ type: 'send', text: 'hello' }, { type: 'interrupt' }, { type: 'mic' }]);
});

test('model, mode and voice menus', (t) => {
  const p = panel(t);
  p.click('#model');
  assert.deepEqual(p.sent, [{ type: 'loadMeta' }]);
  p.post({ type: 'meta', meta: META }, state('listening'));
  assert.equal(p.text('#modelName') + p.text('#effortName'), 'SonnetHigh');
  assert.equal(p.text('.row.checked .name'), 'Sonnet');
  p.button('Low').click();
  p.button('Default').click();
  p.click('#mode');
  p.button('Plan').click();
  p.click('#micMenu');
  p.button('Tap to talk').click();
  p.click('#micMenu');
  p.button('Text only').click();
  p.click('#micMenu');
  p.button('End conversation').click();
  assert.equal(p.$('#menu').hidden, true);
  assert.deepEqual(p.sent.slice(1), [
    { type: 'effort', value: 'low' },
    { type: 'effort', value: '' },
    { type: 'permissionMode', value: 'plan' },
    { type: 'micMode', value: 'tapToTalk' },
    { type: 'replyMode' },
    { type: 'stop' },
  ]);
});

test('slash commands: typing filters, Enter picks', (t) => {
  const p = panel(t);
  p.post({ type: 'meta', meta: META });
  p.type('/');
  assert.equal(p.all('.row').length, 2);
  p.type('/rev');
  assert.equal(p.all('.row').length, 1);
  p.key('Enter');
  assert.equal(p.$('#input').value, '/review ', 'waits for the argument');
  p.type('/com');
  p.key('Enter');
  assert.deepEqual(p.sent, [{ type: 'send', text: '/compact' }]);
  p.type('/');
  p.key('Escape');
  assert.equal(p.$('#menu').hidden, true);
});

test('workflows have a group of their own among the slash commands, and the better match comes first', (t) => {
  const p = panel(t);
  p.post({ type: 'meta', meta: { ...META, commands: [...META.commands!, { name: 'big-review', description: 'A team', hint: '' }] } });
  p.type('/');
  assert.equal(p.all('#menu .heading').length, 0, 'no groups without workflows');
  p.post({ type: 'teams', items: [{ file: '/w', name: '/big-review', description: 'A team' }] });
  const shown = () => p.all('#menu .heading, #menu .name').map((x) => x.textContent);
  assert.deepEqual(shown(), ['Workflows', '/big-review', 'Commands', '/compact', '/review <pr>']);
  p.type('/rev');
  assert.deepEqual(shown(), ['Commands', '/review <pr>', 'Workflows', '/big-review']);
});

const file = (path: string, mention = `@${path}`) => ({ mention, name: path.split('/').at(-1)!, folder: path.split('/').slice(0, -1).join('/') });
const found = (text: string, ...files: ReturnType<typeof file>[]): PanelEvent => ({ type: 'foundFiles', text, files });

test('files with @: what is typed after it is looked for, and Enter writes the chosen one', (t) => {
  const p = panel(t);
  const rows = () => p.all('#menu .row').map((r) => [...r.children].map((x: any) => x.textContent).join(' in '));
  p.type('Look at @');
  assert.deepEqual(p.sent.splice(0), [{ type: 'findFiles', text: '' }]);
  assert.equal(p.text('#menu'), 'Looking for files…');
  p.type('Look at @ca');
  p.type('Look at @car');
  p.post(found('ca', file('old.ts')));
  assert.deepEqual(rows(), [], 'an answer to what isn’t there any more');
  p.post(found('car', file('src/cart.ts'), file('car.md')));
  assert.deepEqual(rows(), ['cart.ts in src', 'car.md in ']);
  p.sent.length = 0;
  p.type('Look at @cart');
  assert.deepEqual(rows(), ['cart.ts in src', 'car.md in '], 'they stay until the next ones are there');
  p.post(found('cart', file('src/cart.ts'), file('test/cart.ts')));
  p.key('ArrowDown');
  p.key('Enter');
  assert.equal(p.$('#input').value, 'Look at @test/cart.ts ');
  assert.equal(p.$('#menu').hidden, true);
  assert.deepEqual(p.sent.splice(0), [{ type: 'findFiles', text: 'cart' }], 'it isn’t sent yet');
  p.type('Look at @test/cart.ts and more');
  p.key('Enter');
  assert.deepEqual(p.sent, [{ type: 'send', text: 'Look at @test/cart.ts and more' }]);
});

test('files with @: in the middle of a text, behind Chinese, and never in an address', (t) => {
  const p = panel(t);
  const typed = (before: string, after = '') => {
    p.$('#input').value = before + after;
    p.$('#input').setSelectionRange(before.length, before.length);
    p.$('#input').dispatchEvent(new p.window.Event('input', { bubbles: true }));
    return p.sent.splice(0).map((c) => (c.type === 'findFiles' ? c.text : c.type));
  };
  assert.deepEqual(typed('See @so', ' and fix it'), ['so']);
  p.post(found('so', file('my notes/so.md', '@"my notes/so.md"')));
  p.click('#menu .row');
  assert.equal(p.$('#input').value, 'See @"my notes/so.md"  and fix it');
  assert.equal(p.$('#input').selectionStart, 'See @"my notes/so.md" '.length);
  assert.deepEqual(typed('看看@so'), ['so']);
  p.post(found('so', file('so.md')));
  p.key('Tab');
  assert.equal(p.$('#input').value, '看看 @so.md ', 'an agent knows it by the space');
  for (const text of ['me@home', 'a.b-c@home', 'npm i @', '/model @']) typed(text);
  assert.deepEqual(typed('me@home'), []);
  assert.deepEqual(typed('see @a@b'), []);
  assert.deepEqual(typed('(@so'), ['so']);
  assert.deepEqual(typed('/review @ca'), ['ca'], 'also for a command');
});

test('files with @: the list belongs to the name at the cursor, and Escape holds for that name', (t) => {
  for (const to of [0, 6]) {
    const p = panel(t);
    const isHidden = () => p.$('#menu').hidden;
    p.type('See @car');
    p.post(found('car', file('src/cart.ts'), file('car.md')));
    assert.equal(isHidden(), false);
    p.$('#input').setSelectionRange(to, to);
    p.key('ArrowLeft', 'keyup');
    assert.equal(isHidden(), true, `the cursor is at ${to}`);
  }
  const p = panel(t);
  const isHidden = () => p.$('#menu').hidden;
  p.type('Hi @a');
  p.post(found('a', file('a.ts'), file('b/a.ts')));
  p.key('Escape');
  p.sent.length = 0;
  p.type('Hi @an');
  assert.deepEqual([isHidden(), p.sent], [true, []]);
  p.key('Enter');
  assert.deepEqual(p.sent.splice(0), [{ type: 'send', text: 'Hi @an' }]);
  p.type('Hi @an and @b');
  assert.deepEqual(p.sent.splice(0), [{ type: 'findFiles', text: 'b' }], 'another one');
});

test('files with @: Enter that is faster than the files waits for them, and sends if there is nothing to choose', (t) => {
  const p = panel(t);
  p.type('@cart');
  p.key('Enter');
  assert.deepEqual(p.sent.splice(0), [{ type: 'findFiles', text: 'cart' }]);
  p.post(found('cart', file('src/cart.ts'), file('cart.md')));
  assert.equal(p.$('#input').value, '@src/cart.ts ');
  p.type('Hi @bob');
  p.key('Enter');
  p.post(found('bob'));
  assert.deepEqual(p.sent.splice(0), [
    { type: 'findFiles', text: 'bob' },
    { type: 'send', text: 'Hi @bob' },
  ]);
  // The whole name is there already.
  p.type('Fix @src/cart.ts');
  p.post(found('src/cart.ts', file('src/cart.ts')));
  assert.equal(p.$('#menu').hidden, true);
  p.key('Enter');
  assert.deepEqual(p.sent.splice(0).at(-1), { type: 'send', text: 'Fix @src/cart.ts' });
  p.type('@x');
  p.key('Escape');
  p.post(found('x', file('x.ts')));
  assert.equal(p.$('#menu').hidden, true, 'the user doesn’t want one');
});

test('files, the open editor and sharing', (t) => {
  const p = panel(t);
  p.post(
    { type: 'attachments', items: [{ id: 3, label: 'a.ts', title: '/x/a.ts' }] },
    { type: 'editor', enabled: true, item: { label: '3 lines selected', title: 't', selection: true } },
    { type: 'sharing', label: 'App: one' },
  );
  assert.equal(p.text('#sharingLabel'), 'Claude can see: App: one');
  p.click('#chips button');
  p.click('#editorChip button');
  p.click('#share');
  p.post({ type: 'sharing' });
  p.click('#share');
  p.click('#comment');
  assert.match(p.$('#comment').title, /Freeze the screen/);
  p.click('#add');
  p.button('Share open file').click();
  assert.deepEqual(p.sent, [
    { type: 'removeAttachment', id: 3 },
    { type: 'dismissEditor' },
    { type: 'stopSharing' },
    { type: 'shareScreen' },
    { type: 'commentOnScreen' },
    { type: 'shareEditor', value: false },
  ]);
});

test('comments on a web page are offered where the app has a browser for them', (t) => {
  const p = openPanel({ without: 'phone' });
  t.after(() => p.close());
  p.click('#add');
  p.button('Comment on a web page').click();
  assert.deepEqual(p.sent.at(-1), { type: 'commentOnPage' });
  const older = panel(t);
  older.click('#add');
  assert.throws(() => older.button('Comment on a web page'));
});

test('usage window', (t) => {
  const p = panel(t);
  const context = {
    usedTokens: 40_000,
    windowTokens: 200_000,
    limitTokens: 160_000,
    percentLeft: 75,
    autoCompact: true,
    categories: [
      { id: 'free', name: 'Free space', kind: 'free', tokens: 160_000 },
      { id: 'messages', name: 'Messages', kind: 'used', tokens: 40_000 },
    ],
  } as const;
  p.post({ type: 'meta', meta: META }, { type: 'context', info: { ...context, categories: [...context.categories] } });
  assert.equal(p.$('#usage').hidden, true, 'less than half is used');
  p.click('#chat');
  p.button('Context and plan usage').click();
  p.post({ type: 'usage', info: { limits: [{ label: 'Week', percentUsed: 92 }] } });
  assert.equal(p.text('#usageTotal'), '40.0k / 200k tokens (20%)');
  assert.equal(p.text('#usageRows tr'), 'Messages40.0k20.0%');
  assert.match(p.text('#planLimits'), /Week92% used/);
  assert.ok(p.$('.meter.critical'));
  p.click('#compact');
  assert.equal(p.$('#usageDialog').open, false);
  assert.deepEqual(p.sent, [{ type: 'loadUsage' }, { type: 'send', text: '/compact' }]);
  p.post({ type: 'context', info: { ...context, percentLeft: 50, categories: [] } });
  assert.equal(p.$('#usage').hidden, false);
});

test('conversation menu', (t) => {
  const p = panel(t);
  for (const b of ['New conversation', 'New chat in a tab', 'Rewind…', 'Fork', 'Conversations…', 'Open in Claude Code']) {
    p.click('#chat');
    p.button(b).click();
  }
  assert.deepEqual(p.sent, [{ type: 'newSession' }, { type: 'newTab' }, { type: 'rewind' }, { type: 'send', text: '/fork' }, { type: 'useSession' }, { type: 'openInClaudeCode' }]);
});

test('prompt cache countdown', (t) => {
  const p = panel(t);
  p.post({ type: 'cache', info: { expiresAt: Date.now() + 200_000, ttlMinutes: 5, tokens: 12_345 } });
  assert.equal(p.text('#cache'), '◷ 4m');
  p.post({ type: 'cache', info: { expiresAt: Date.now() - 1, ttlMinutes: 5, tokens: 12_345 } });
  assert.ok(p.$('#cache.expired'));
  p.post({ type: 'cache' });
  assert.equal(p.$('#cache').hidden, true);
});

test('agent map', (t) => {
  const p = panel(t);
  const task = (id: string, rest: Partial<TaskInfo>): TaskInfo => ({
    id,
    kind: 'agent',
    title: `Do ${id}`,
    status: 'running',
    startedAt: Date.now() - 70_000,
    steps: [],
    ...rest,
  });
  assert.equal(p.$('#agents').hidden, true);
  p.click('#chat');
  p.button('Agent map').click();
  assert.equal(p.text('#mapBody .detail'), '1 agent', 'can be opened when nothing runs');
  p.click('#mapClose');

  p.post({ type: 'tasks', tasks: [task('s', { kind: 'shell' })] });
  assert.equal(p.$('#agents').hidden, true, 'a background command is not an agent');

  const tasks = [
    task('a', { now: 'Reading a.ts', tokens: 69_700, prompt: 'Look <b>here</b>', steps: ['Read a.ts'], agentType: 'Explore' }),
    task('b', { parent: 'a', status: 'completed', endedAt: Date.now() - 41_000, report: 'All good' }),
    task('s', { kind: 'shell', title: 'Watch', toolId: 'tool-s', prompt: 'npm run watch' }),
  ];
  p.post({ type: 'tool', id: 'tool-s', name: 'Bash', summary: 'npm run watch', title: 'Watch' }, { type: 'tasks', tasks });
  assert.equal(p.text('#agentCount'), '3 agents', 'the main one counts, as in the map');
  assert.match(p.$('#agents').title, /1 subagent working/);
  p.click('#agents');
  assert.deepEqual(
    p.all('#mapBody .detail').map((e) => e.textContent),
    ['3 agents', '1 background task'],
  );
  assert.equal(p.text('.branch > [data-key=a]'), 'Do aReading a.ts1m 10s69.7k tokens');
  assert.equal(p.text('.branch .branch > [data-key=b]'), 'Do bFinished29s');

  p.click('[data-key=a]');
  assert.equal(p.text('#mapTitle'), 'Do a');
  assert.match(p.text('#mapBody'), /Working · Explore.*Look <b>here<\/b>.*Read a\.ts/s);
  p.$('[data-key=Stop]').focus();
  p.post({ type: 'tasks', tasks });
  assert.equal(p.document.activeElement.textContent, 'Stop', 'an update keeps the focus');
  const stop = p.$('[data-key=Stop]');
  stop.dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }));
  p.post({ type: 'tasks', tasks });
  assert.equal(p.$('[data-key=Stop]'), stop, 'an update in the middle of a click waits');
  stop.dispatchEvent(new p.window.Event('pointerup', { bubbles: true }));
  stop.click();
  p.click('#mapBack');
  p.click('[data-key=b]');
  assert.match(p.text('#mapBody'), /All good/);
  assert.equal(p.all('#mapBody button').length, 0);
  p.click('#mapBack');
  p.click('[data-key=s]');
  p.button('Show in chat').click();
  assert.equal(p.$('#mapDialog').open, false);
  assert.equal(p.$('[data-tool=tool-s]').open, true);
  p.post({ type: 'tasks', tasks: [] });
  assert.equal(p.$('#agents').hidden, true);
  assert.deepEqual(p.sent, [{ type: 'stopTask', id: 'a' }]);
});

test('the agent map keeps the subagents of an agent the user switched away from', (t) => {
  const p = panel(t);
  const task = (id: string, status: TaskInfo['status']): TaskInfo => ({ id, kind: 'agent', title: `Do ${id}`, status, startedAt: 0, endedAt: 1000, steps: ['Read a.ts'] });
  const earlier = [{ agent: 'Claude', tasks: [task('c', 'stopped')] }];
  p.post({ type: 'tasks', tasks: [], earlier });
  assert.equal(p.text('#agentCount'), '2 agents');
  assert.match(p.$('#agents').title, /all subagents have finished/);
  p.post({ type: 'tasks', tasks: [task('g', 'running')], earlier });
  p.click('#agents');
  assert.deepEqual(
    p.all('#mapBody .detail').map((e) => e.textContent),
    ['Claude, now · 2 agents', 'Claude, before you switched · 1 subagent'],
  );
  p.click('[data-key=c]');
  assert.match(p.text('#mapBody'), /Stopped.*Read a\.ts/s);
});

test('the agent map shows workflows in the background', (t) => {
  const p = panel(t);
  const run = { id: 'r', workflow: '/look', title: 'Fix the login', agent: 'Claude', state: 'working' as const };
  p.post({ type: 'background', runs: [{ ...run, tasks: [] }] });
  assert.equal(p.$('#agents').hidden, false, 'also before it has subagents');
  assert.match(p.$('#agents').title, /a workflow is working/);
  const tasks: TaskInfo[] = [
    { id: 'r a', kind: 'agent', title: 'Step 1', by: 'Copilot', model: 'GPT-6 Luna', status: 'running', startedAt: 0, steps: ['Read a.ts'] },
    { id: 'r b', parent: 'r a', kind: 'agent', title: 'Inside', status: 'completed', startedAt: 0, endedAt: 1, steps: [] },
  ];
  p.post({ type: 'background', runs: [{ ...run, tasks }] });
  assert.equal(p.text('#agentCount'), '4 agents');
  p.click('#agents');
  assert.match(p.all('#mapBody .detail')[1].textContent, /^\/look, in the background · 3 agents$/);
  assert.match(p.text('[data-key=r]'), /Team lead: Fix the login.*Claude · Working/);
  assert.equal(p.$('.branch .branch [data-key="r b"]') !== null, true);
  assert.match(p.text('[data-key="r a"]'), /Copilot · GPT-6 Luna · Working/);
  p.click('[data-key="r a"]');
  assert.match(p.text('#mapBody'), /Read a\.ts/);
  assert.ok(!p.all('#mapBody button').some((b) => b.textContent === 'Stop'), 'it is not of this conversation');
  p.button('Open Runs').click();
  assert.deepEqual(p.sent.at(-1), { type: 'openHub', tab: 'runs' });
  assert.equal(p.$('#mapDialog').open, false);
  p.post({ type: 'background', runs: [{ ...run, state: 'waiting', tasks: [] }] });
  assert.match(p.$('#agents').title, /1 workflow waiting for you/);
});

test('the agent map opens at an agent or a workflow that was clicked on the Runs page', (t) => {
  const p = panel(t);
  const task: TaskInfo = { id: 'r a', kind: 'agent', title: 'Build it', status: 'running', startedAt: 0, steps: ['Read a.ts'] };
  p.post({ type: 'background', runs: [{ id: 'r', workflow: '/look', title: 'Fix the login', agent: 'Claude', state: 'working', tasks: [task] }] }, { type: 'openMap', key: 'r a' });
  assert.deepEqual([p.$('#mapDialog').open, p.text('#mapTitle')], [true, 'Build it']);
  p.post({ type: 'openMap', key: 'r' });
  assert.deepEqual([p.text('#mapTitle'), p.document.activeElement.dataset.key], ['Agent map', 'r']);
});

test('what is to be opened in the agent map waits until the page is there', () => {
  const page = new VoicePanel('' as never, { receive() {}, front() {}, changed() {}, closed() {} });
  const got: string[] = [];
  let receive = (_m: PanelCommand): void => {};
  const webview = { asWebviewUri: (u: string) => u, cspSource: 'x', postMessage: (e: PanelEvent) => got.push(e.type), onDidReceiveMessage: (f: typeof receive) => (receive = f) };
  page.post({ type: 'openMap', key: 'a' });
  page.resolveWebviewView({ webview, onDidDispose: () => {} } as never);
  page.post({ type: 'tasks', tasks: [] });
  got.length = 0;
  receive({ type: 'ready' });
  assert.deepEqual(got, ['tasks', 'openMap']);
  receive({ type: 'ready' });
  assert.deepEqual(got.slice(2), ['tasks'], 'only once');
  page.post({ type: 'openMap', key: 'b' });
  assert.equal(got.at(-1), 'openMap');
});

test('settings menu', (t) => {
  const p = panel(t);
  for (const b of ['Home', 'Sub-agents', 'Workflows', 'Runs', 'Inbox', 'Project board', 'Preferences', 'Accounts', 'All settings']) {
    p.click('#settings');
    p.button(b).click();
  }
  assert.deepEqual(p.sent, [
    { type: 'openHub', tab: 'home' },
    { type: 'openHub', tab: 'agents' },
    { type: 'openHub', tab: 'workflows' },
    { type: 'openHub', tab: 'runs' },
    { type: 'openHub', tab: 'inbox' },
    { type: 'openHub', tab: 'board' },
    { type: 'openHub', tab: 'preferences' },
    { type: 'openHub', tab: 'accounts' },
    { type: 'openSettings' },
  ]);
});

/** The rows behind the gear from Preferences on, each as its name and what it says. */
function fromPreferences(p: ReturnType<typeof openPanel>, name: string): string[][] {
  p.click('#settings');
  const rows = p.all('#menu .row').map((r) => [...r.children].map((x) => x.textContent as string));
  const at = rows.findIndex((r) => r[0] === name);
  return rows.slice(at, at + 2);
}

test('the menu behind the gear names the display language, and has a row of its own for it', (t) => {
  const p = panel(t);
  assert.deepEqual(fromPreferences(p, 'Preferences'), [
    ['Preferences', 'Display language, look, voice, microphone and permissions'],
    ['Display language', 'Show Antiphon in another language'],
  ]);
  p.button('Display language').click();
  p.click('#settings');
  p.button('Preferences').click();
  assert.deepEqual(p.sent, [
    { type: 'openHub', tab: 'preferences' },
    { type: 'openHub', tab: 'preferences' },
  ]);
  const silent = openPanel({ without: 'voice' });
  t.after(() => silent.close());
  assert.deepEqual(fromPreferences(silent, 'Preferences'), [
    ['Preferences', 'Display language, look, permissions and projects'],
    ['Display language', 'Show Antiphon in another language'],
  ]);
});

test('in German, the menu behind the gear names the display language in German', (t) => {
  otherApp(t, { antiphon: { displayLanguage: 'de' } });
  const p = openPanel();
  t.after(() => p.close());
  assert.deepEqual(fromPreferences(p, 'Einstellungen'), [
    ['Einstellungen', 'Anzeigesprache, Aussehen, Stimme, Mikrofon und Berechtigungen'],
    ['Anzeigesprache', 'Antiphon in einer anderen Sprache anzeigen'],
  ]);
  const silent = openPanel({ without: 'voice' });
  t.after(() => silent.close());
  assert.equal(fromPreferences(silent, 'Einstellungen')[0][1], 'Anzeigesprache, Aussehen, Berechtigungen und Projekte');
});

test('switching between regular chat and an agent team', (t) => {
  const p = panel(t);
  const items = [{ file: '/p/ship.md', name: 'ship', description: 'Build and review' }];
  p.post({ type: 'teams', items });
  assert.equal(p.text('#chatKind'), 'Regular chat');
  p.click('#team');
  p.button('ship').click();
  p.post({ type: 'teams', items, active: '/p/ship.md' });
  assert.match(p.text('#chatKind'), /Team: ship/);
  p.click('#team');
  p.button('Regular chat').click();
  p.click('#team');
  p.button('Auto').click();
  p.post({ type: 'teams', items, active: 'auto' });
  assert.equal(p.text('#chatKind'), 'Team: Auto');
  assert.equal(p.$('#team').classList.contains('on'), true);
  p.click('#team');
  p.button('Edit workflows').click();
  assert.deepEqual(
    p.sent.filter((m) => m.type !== 'loadTeams'),
    [{ type: 'team', file: '/p/ship.md' }, { type: 'team' }, { type: 'team', file: 'auto' }, { type: 'openHub', tab: 'workflows' }],
  );
});

test('no workflows yet: the team menu leads to making one', (t) => {
  const p = panel(t);
  p.click('#team');
  p.button('Create a workflow').click();
  assert.deepEqual(p.sent.at(-1), { type: 'openHub', tab: 'workflows' });
});

test('a second click on an icon at the top closes its menu', (t) => {
  const p = panel(t);
  p.click('#settings');
  assert.equal(p.$('#menu').hidden, false);
  p.click('#settings');
  assert.equal(p.$('#menu').hidden, true);
});

test('switching to an agent that can do less hides the rest', (t) => {
  const p = panel(t);
  p.post({ type: 'meta', meta: META });
  p.click('#who');
  const offered = () => p.all('#menu button').map((b) => /Claude|Copilot|Codex|Accounts/.exec(b.textContent)?.[0]);
  assert.deepEqual(offered(), ['Claude', 'Accounts'], 'only who is signed in');
  assert.ok(
    p.sent.some((m) => m.type === 'loadAgents'),
    'looks again',
  );
  p.post({ type: 'agents', items: AGENTS });
  assert.deepEqual(offered(), ['Claude', 'Copilot', 'Accounts']);
  p.sent.length = 0;
  p.button('Copilot').click();
  assert.deepEqual(p.sent, [{ type: 'agent', value: 'copilot' }]);
  const none = { teams: false, rewind: false, fork: false, background: false, stopTasks: false, claudePanel: false };
  p.post({ type: 'meta', meta: { ...META, agent: { ...AGENTS[1], can: none } } });
  assert.equal(p.text('#whoName'), 'Copilot');
  assert.match(p.text('.hint'), /Copilot answers out loud/);
  p.post(state('thinking'));
  assert.equal(p.text('#label'), 'Copilot is thinking…');
  assert.equal(p.$('#who').dataset.agent, 'copilot');
  assert.equal(p.text('#chatKind'), '');
  assert.equal(p.$('#team').hidden, true);
  assert.ok(p.$('body.noRewind'));
  p.click('#chat');
  const rows = p.all('#menu .name').map((e) => e.textContent);
  assert.deepEqual(rows, ['New conversation', 'New chat in a tab', 'Conversations…', 'Agent map', 'Context and plan usage']);
  assert.match(p.text('#menu'), /Agent mapSubagents of all agents/);
  p.post({ type: 'tasks', tasks: [{ id: 'a', kind: 'agent', title: 'Look', status: 'running', startedAt: Date.now(), steps: [] }] });
  p.click('#agents');
  p.click('[data-key=a]');
  assert.equal(p.$('[data-key=Stop]'), null, 'it cannot stop one alone');
  p.click('#mapClose');
  p.post({ type: 'tool', id: '1', name: 'Bash', summary: 'npm test', title: '' }, { type: 'toolOutput', id: '1', text: 'x', truncated: false, background: false });
  assert.equal(p.all('.toolActions button').length, 0);
});

test('the page lets VS Code keep what a chat shows', (t) => {
  const p = openPanel();
  t.after(() => p.close());
  const chat = { agent: 'copilot', session: 's1', cwd: '/p', title: 'Fix it' };
  p.post({ type: 'keep', chat });
  assert.deepEqual([p.kept, p.errors], [[chat], []]);
});

test('the cursor is in a chat that opens as a tab, but in the desktop app the window puts it there', (t) => {
  const cursor = (o: Parameters<typeof openPanel>[0]) => {
    const p = openPanel(o);
    t.after(() => p.close());
    assert.deepEqual(p.errors, []);
    return p.document.activeElement.id;
  };
  assert.deepEqual([cursor({ inTab: true }), cursor({}), cursor({ inTab: true, inDesktop: true })], ['input', '', '']);
});

test('a chat that runs in another window says so, and leaves out what only that window has', (t) => {
  const p = panel(t);
  p.post({ type: 'meta', meta: META }, { type: 'editor', enabled: true, item: { label: 'a.ts', title: 'a.ts', selection: false } }, { type: 'shared', alsoIn: ['Antiphon'] });
  assert.equal(p.text('#shared'), 'Also open in Antiphon');
  assert.ok(!p.document.body.classList.contains('runsElsewhere'));
  p.post({ type: 'shared', runsIn: 'VS Code', alsoIn: [] });
  assert.equal(p.text('#shared'), 'Runs in VS Code');
  assert.match(p.$('#shared').title, /it goes on here/);
  assert.ok(p.document.body.classList.contains('runsElsewhere'));
  assert.match(p.$('#input').placeholder, /^Type/);
  p.$('#chat').click();
  assert.doesNotMatch(p.text('#menu'), /Claude Code panel/);
  p.$('#add').click();
  assert.match(p.text('#menu'), /Current file or selection/);
  assert.doesNotMatch(p.text('#menu'), /Share open file/);
  p.post({ type: 'shared', alsoIn: [] });
  assert.ok(p.$('#shared').hidden && !p.document.body.classList.contains('runsElsewhere'));
  assert.match(p.$('#input').placeholder, /^Talk or type/);
});

const LINE: SentFile[] = [
  { label: 'plan.PNG', path: '/shop/plan.PNG' },
  { label: 'notes.md', path: '/shop/notes.md' },
  { label: 'cart.ts:2-4', path: '/shop/cart.ts', lines: [2, 4] },
  { label: 'Export CSV' },
];
const sentLine = (p: ReturnType<typeof openPanel>, files: SentFile[]) => p.post({ type: 'info', text: `📎 ${files.map((f) => f.label).join(', ')}`, files });

test('sent files: each name that is a file is a link, and what a click sends says which file and how', (t) => {
  const p = panel(t);
  sentLine(p, LINE);
  const line = p.$('#log .note');
  assert.equal(line.textContent, '📎 plan.PNG, notes.md, cart.ts:2-4, Export CSV');
  assert.deepEqual(
    p.all('#log .note a').map((a) => [a.textContent, a.getAttribute('href'), a.className]),
    [
      ['plan.PNG', '#', ''],
      ['notes.md', '#', ''],
      ['cart.ts:2-4', '#', ''],
    ],
  );
  p.click('#log .note a:nth-of-type(2)');
  p.click('#log .note a:nth-of-type(3)');
  assert.deepEqual(p.sent, [
    { type: 'openFile', path: '/shop/notes.md' },
    { type: 'openFile', path: '/shop/cart.ts#L2-4' },
  ]);
});

test('sent files: a name is shown as it is, also if it looks like HTML, and a % in it is not lost', (t) => {
  const p = panel(t);
  const name = '<img src=x onerror=alert(1)>.png';
  sentLine(p, [
    { label: name, path: `/shop/${name}` },
    { label: '100%25:7.txt:2-4', path: '/shop/100%25:7.txt', lines: [2, 4] },
    { label: 'a%20b.txt', path: '/shop/a%20b.txt' },
  ]);
  assert.equal(p.all('#log img').length, 0);
  assert.equal(p.$('#log .note a').textContent, name);
  assert.deepEqual(
    p.all('#log a[data-file]').map((a) => a.dataset.file),
    ['/shop/100%2525:7.txt#L2-4', '/shop/a%2520b.txt'],
  );
});

test('sent files: where the Mac is not, the names are text, and a line of an older window stays as it is', (t) => {
  const p = openPanel({ without: 'mac' });
  t.after(() => p.close());
  sentLine(p, LINE);
  p.post({ type: 'info', text: '📎 old.png' });
  assert.equal(p.all('#log .note a').length, 0);
  assert.deepEqual(
    p.all('#log .note').map((n) => n.textContent),
    ['📎 plan.PNG, notes.md, cart.ts:2-4, Export CSV', '📎 old.png'],
  );
});

test('sent pictures: a click on the name opens a pop-up, which asks for the picture and shows it', (t) => {
  const p = panel(t);
  sentLine(p, LINE);
  p.click('#log .note a');
  assert.deepEqual(p.sent, [{ type: 'showPicture', path: '/shop/plan.PNG' }]);
  const dialog = p.$('#pictureDialog');
  assert.ok(dialog.open);
  assert.equal(p.text('#pictureTitle'), 'plan.PNG');
  assert.deepEqual([p.$('#pictureSays').hidden, p.text('#pictureSays'), p.$('#picture').hidden], [false, 'Loading…', true]);
  assert.equal(p.$('#picture').getAttribute('alt'), 'plan.PNG');
  p.post({ type: 'sentPicture', path: '/shop/plan.PNG', data: 'data:image/png;base64,eA==' });
  assert.deepEqual([p.$('#pictureSays').hidden, p.$('#picture').hidden, p.$('#picture').getAttribute('src')], [true, false, 'data:image/png;base64,eA==']);
  // Closed with the ×, and the picture is gone.
  p.click('#pictureClose');
  assert.ok(!dialog.open);
  assert.equal(p.$('#picture').getAttribute('src'), null);
  assert.deepEqual(p.errors, []);
});

test('sent pictures: a click outside of the pop-up closes it, one inside does not', (t) => {
  const p = panel(t);
  sentLine(p, LINE);
  p.click('#log .note a');
  p.click('#pictureTitle');
  assert.ok(p.$('#pictureDialog').open);
  p.click('#pictureDialog');
  assert.ok(!p.$('#pictureDialog').open);
});

test('sent pictures: the pop-up says why a picture is not shown', (t) => {
  const p = panel(t);
  sentLine(p, LINE);
  for (const [why, says] of [
    ['gone', 'This picture isn’t there any more.'],
    ['large', 'This picture is larger than 10 MB, so it can’t be shown here.'],
    ['unknown', 'This file can’t be shown as a picture.'],
  ] as const) {
    p.click('#log .note a');
    p.post({ type: 'sentPicture', path: '/shop/plan.PNG', why });
    assert.deepEqual([p.text('#pictureSays'), p.$('#pictureSays').hidden, p.$('#picture').hidden], [says, false, true]);
    p.click('#pictureClose');
  }
  // What the file holds is no picture.
  p.click('#log .note a');
  p.post({ type: 'sentPicture', path: '/shop/plan.PNG', data: 'data:image/png;base64,aGVsbG8=' });
  p.$('#picture').dispatchEvent(new p.window.Event('error'));
  assert.deepEqual([p.text('#pictureSays'), p.$('#pictureSays').hidden, p.$('#picture').hidden], ['This file can’t be shown as a picture.', false, true]);
});

test('sent pictures: an answer for another picture, or for a pop-up that is closed, changes nothing', (t) => {
  const p = panel(t);
  sentLine(p, [
    { label: 'a.png', path: '/shop/a.png' },
    { label: 'b.png', path: '/shop/b.png' },
  ]);
  p.click('#log .note a');
  p.click('#pictureClose');
  p.post({ type: 'sentPicture', path: '/shop/a.png', data: 'data:image/png;base64,YQ==' });
  assert.equal(p.$('#picture').getAttribute('src'), null);
  p.click('#log .note a:nth-of-type(2)');
  p.post({ type: 'sentPicture', path: '/shop/a.png', why: 'gone' });
  assert.deepEqual([p.text('#pictureTitle'), p.text('#pictureSays'), p.$('#picture').getAttribute('src')], ['b.png', 'Loading…', null]);
});
