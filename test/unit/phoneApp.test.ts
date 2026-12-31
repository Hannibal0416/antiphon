import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PhoneRun, PhoneRunView } from '@antiphon/shared/phone/messages';
import { app, CHAT, KEY, SHOP, wait } from '../helpers/phoneApp';

// The phone's list and what is around a chat, in a simulated browser. test/desktop/phone.test.ts has the real one.

test('phone app: the list has the projects with their chats and runs, and starts new ones', async (t) => {
  const a = await app(t);
  assert.match(a.text('.state'), /Connected to My Mac/);
  assert.match(a.text('.row'), /Fix the cartClaude · waits for you/);
  assert.ok(a.$('.row .dot.you'));
  assert.match(a.text('.run'), /Ship itship · Works · Step 2 of 2: Build/);
  a.answers.newProject = () => {
    throw new Error('Trust ~/workspace first');
  };
  a.$('.newProject input').value = 'cafe';
  a.button('Make it').click();
  await wait();
  assert.match(a.text('.said'), /Trust ~\/workspace first/);
  assert.equal(a.button('Make it').disabled, false);
  a.answers.newChat = () => ({ window: 'w1', chat: 'c9' });
  a.$('[aria-label="New chat in shop"]').click();
  await wait();
  assert.ok(a.$('iframe') && a.document.body.classList.contains('inChat'));
  // What the user writes in a page that doesn’t listen yet would go nowhere.
  const { style } = a.$('iframe') as HTMLElement;
  assert.equal(style.visibility, 'hidden');
  await a.says({ type: 'ready' });
  assert.equal(style.visibility, '');
  assert.deepEqual(a.did.at(-1), { type: 'open', chat: { window: 'w1', chat: 'c9' } });
  a.connected(false);
  assert.match(a.text('.state') + a.text('.news'), /isn’t there now.*isn’t there now/);
  a.connected(true);
  assert.equal(a.$('.news').hidden, true);
  a.heard({ type: 'list', projects: [] });
  assert.match(a.text('.list'), /No project is open/);
});

test('phone app: what the Mac doesn’t take comes back into the box, and links open outside', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  // Before it listens, there is nobody to tell.
  a.heard({ type: 'event', chat: CHAT, event: { type: 'info', text: 'early' } });
  await a.says({ type: 'ready' });
  a.heard({ type: 'open', chat: CHAT, agent: 'claude', session: 's1' });
  a.heard({ type: 'event', chat: { window: 'w1', chat: 'c2' }, event: { type: 'info', text: 'of another chat' } });
  a.heard({ type: 'event', chat: CHAT, event: { type: 'info', text: 'of this one' } });
  assert.deepEqual(
    a.shown.flatMap((e) => (e.type === 'info' ? [e.text] : [])),
    ['of this one'],
  );
  assert.ok(a.shown.some((e) => e.type === 'clear'));
  a.answers.do = () => {
    throw new Error('Your Mac doesn’t answer.');
  };
  await a.says({ type: 'send', text: 'Do it' });
  assert.deepEqual(a.shown.slice(-2), [
    { type: 'error', text: 'Your Mac doesn’t answer.' },
    { type: 'setInput', text: 'Do it', adds: true },
  ]);
  const { length } = a.did;
  await a.says({ type: 'focus' });
  assert.equal(a.did.length, length);
  const opened: string[] = [];
  a.window.open = (url: string) => void opened.push(url);
  await a.says({ openLink: 'https://example.com/' });
  await a.says({ openLink: 'javascript:alert(1)' });
  assert.deepEqual(opened, ['https://example.com/']);
  // Somebody else can't say anything.
  a.window.dispatchEvent(new a.window.MessageEvent('message', { data: { type: 'send', text: 'x' }, origin: a.window.location.origin, source: a.window }));
  assert.equal(a.did.length, length);
});

test('phone app: a chat that moves to another window is found again, and one that was closed can be opened again', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  a.heard({ type: 'open', chat: CHAT, agent: 'claude', session: 's1' });
  a.heard({ type: 'list', projects: [{ ...SHOP, chats: [] }] });
  a.heard({ type: 'closed', chat: CHAT, why: 'It was closed on your Mac.', soon: true });
  assert.match(a.text('.news'), /Looking for it in another window/);
  const there = { ...CHAT, window: 'w2', chat: 'c7' };
  a.heard({ type: 'list', projects: [{ ...SHOP, window: 'w2', chats: [there] }] });
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'open', chat: { window: 'w2', chat: 'c7' } });
  a.heard({ type: 'open', chat: there, agent: 'claude', session: 's1' });
  assert.equal(a.$('.news').hidden, true);
  await a.says({ type: 'interrupt' });
  assert.deepEqual(a.did.at(-1), { type: 'do', chat: { window: 'w2', chat: 'c7' }, command: { type: 'interrupt' } });
  a.heard({ type: 'closed', chat: there, why: 'Too many chats are open here.' });
  assert.match(a.text('.news'), /Too many chats/);
  a.button('Open again').click();
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'open', chat: { window: 'w2', chat: 'c7' } });
  // Another chat takes its place, and the Mac needn't tell of this one any more.
  a.heard({ type: 'list', projects: [SHOP] });
  a.button('Other').click();
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'leave', chat: { window: 'w2', chat: 'c7' } });
  assert.equal(a.document.querySelectorAll('iframe').length, 1);
  assert.equal(a.text('.title'), 'Other');
  a.heard({ type: 'removed' });
  assert.equal(a.removed(), 1);
});

test('phone app: a message that doesn’t arrive after the user went to another chat is in the box of its chat', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  let fail!: (err: Error) => void;
  a.answers.do = () => new Promise((_, reject) => (fail = reject));
  await a.says({ type: 'send', text: 'KEEP THIS' });
  a.button('Other').click();
  await wait();
  // Or the Mac would refuse it, because the chat isn't open there any more.
  assert.ok(!a.did.some((d) => d.type === 'leave'));
  fail(new Error('Your Mac doesn’t answer.'));
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'leave', chat: { window: 'w1', chat: 'c1' } });
  assert.match(a.text('.said'), /“Fix the cart” didn’t get your message, so it is in its box again/);
  a.shown.length = 0;
  a.button('Fix the cart').click();
  await a.says({ type: 'ready' });
  assert.ok(a.shown.some((e) => e.type === 'setInput' && e.text === 'KEEP THIS'));
});

test('phone app: a page that could not come through a tunnel is loaded again', async (t) => {
  const a = await app(t);
  a.connected(false);
  a.$('.row').click();
  const loads: string[] = [];
  Object.defineProperty(a.$('iframe'), 'src', {
    set(url: string) {
      loads.push(url);
    },
  });
  a.connected(true);
  a.button('Fix the cart').click();
  assert.deepEqual(loads, ['/chat.html', '/chat.html']);
  await a.says({ type: 'ready' });
  a.connected(false);
  a.connected(true);
  assert.equal(loads.length, 2, 'one that is there stays');
  // A chat that was closed still says so after a tunnel, and a tap in the list opens it again.
  a.heard({ type: 'closed', chat: CHAT, why: 'Gone.' });
  a.connected(false);
  a.connected(true);
  assert.match(a.text('.news'), /Gone\./);
  const { length } = a.did;
  a.button('Fix the cart').click();
  assert.deepEqual(a.did.slice(length), [{ type: 'open', chat: { window: 'w1', chat: 'c1' } }]);
});

test('phone app: a chat that is still closed is asked for once a second and not for ever, and + makes one chat', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  const { length } = a.did;
  a.answers.open = () => a.heard({ type: 'closed', chat: CHAT, why: 'It was closed on your Mac.', soon: true });
  a.heard({ type: 'closed', chat: CHAT, why: 'It was closed on your Mac.', soon: true });
  for (let s = 0; s < 40; s++) {
    t.mock.timers.tick(1000);
    a.heard({ type: 'list', projects: [SHOP] });
    await new Promise(setImmediate);
  }
  const tries = a.did.length - length;
  assert.ok(tries > 20 && tries < 35, String(tries));
  assert.match(a.text('.news'), /It was closed on your Mac/);
  a.answers.newChat = () => new Promise(() => {});
  a.$('[aria-label="New chat in shop"]').click();
  a.heard({ type: 'list', projects: [SHOP] });
  assert.equal(a.$('[aria-label="New chat in shop"]').disabled, true);
});

const RUNS: PhoneRun[] = [
  { window: 'w1', id: 'r1', workflow: 'ship', title: 'Ship it', state: 'working', steps: ['Plan', 'Build, task 4 of 10'], at: 1 },
  { window: 'w1', id: 'r2', workflow: 'ship', title: 'Next', state: 'queued' },
  { window: 'w1', id: 'r3', workflow: 'ship', title: 'Old', state: 'suspended' },
  { window: 'w1', id: 'r4', workflow: 'ship', title: 'Broke', state: 'failed' },
  { window: 'w1', id: 'r5', workflow: 'ship', title: 'Given', state: 'aborted' },
  { window: 'w1', id: 'r6', workflow: 'ship', title: 'Over', state: 'done' },
];
const folds = (a: Awaited<ReturnType<typeof app>>) =>
  [...a.document.querySelectorAll('.runs')].map((d: any) => ({
    head: d.querySelector('summary').textContent,
    open: d.open,
    runs: [...d.querySelectorAll('.run strong')].map((s: any) => s.textContent),
    waits: d.querySelector('summary .dot.you')?.getAttribute('aria-label'),
  }));

test('phone app: runs are under headings that fold, and a folded one shows that a run waits', async (t) => {
  const a = await app(t);
  a.heard({ type: 'list', projects: [{ ...SHOP, runs: RUNS }] });
  assert.deepEqual(folds(a), [
    { head: 'Running workflows (2)', open: true, runs: ['Ship it', 'Next'], waits: undefined },
    { head: 'Stopped workflows (3)', open: false, runs: ['Old', 'Broke', 'Given'], waits: undefined },
  ]);
  assert.match(a.text('.run'), /ship · Works · Step 2 of 2: Build, task 4 of 10/);
  // The user folds one, closes the page and opens it again.
  a.$('.runs summary').click();
  await wait();
  // Its own, so that what it puts in place of the browser is taken away before that of the first one.
  await t.test('opened again', async (again) => {
    const b = await app(again, { more: { localStorage: a.window.localStorage } });
    const other = { ...SHOP, name: 'cafe', folder: '~/work/cafe', runs: [RUNS[0]] };
    b.heard({ type: 'list', projects: [{ ...SHOP, runs: [{ ...RUNS[0], waits: true }] }, other] });
    assert.deepEqual(folds(b), [
      { head: 'Running workflows (1)', open: false, runs: ['Ship it'], waits: 'Waits for you' },
      { head: 'Running workflows (1)', open: true, runs: ['Ship it'], waits: undefined },
    ]);
  });
});

const SHIP = { window: 'w1', run: 'r1' };
const VIEW: PhoneRunView = {
  workflow: 'ship',
  title: 'Ship it',
  state: 'working',
  steps: [
    { title: 'Plan', state: 'done' },
    { title: 'Docs', state: 'skipped' },
    { title: 'Check', state: 'missing' },
    { title: 'Build', state: 'now' },
    { title: 'Report', state: '' },
  ],
  agents: [{ name: 'developer', title: 'Step 4: build the cart', now: 'Runs the tests' }],
  said: 'The developer works on it.',
  lost: '1 agent reached the token limit.',
};
const steps = (a: Awaited<ReturnType<typeof app>>) =>
  [...a.document.querySelectorAll('.runPage .steps li')].map((li: any) => [li.querySelector('.step').textContent, li.dataset.state ?? '', li.querySelector('.dim')?.textContent ?? '']);

test('phone app: a tap on a run opens its page, which shows what the Mac says about it', async (t) => {
  const a = await app(t);
  a.$('.run').click();
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'open', run: SHIP });
  assert.equal(a.$('iframe'), null);
  assert.ok(a.document.body.classList.contains('inChat'));
  assert.equal(a.text('.title'), 'Ship it');
  // What the list knows, until the run's window says more.
  assert.match(a.text('.runPage'), /Works · Step 2 of 2: Build/);
  a.heard({ type: 'run', run: { window: 'w1', run: 'r9' }, view: { ...VIEW, title: 'Of another run' } });
  a.heard({ type: 'run', run: SHIP, view: VIEW });
  assert.equal(a.text('.title'), 'Ship it');
  assert.match(a.text('.runPage'), /ship · Works/);
  assert.deepEqual(steps(a), [
    ['Plan', 'done', 'done'],
    ['Docs', 'skipped', 'skipped'],
    ['Check', 'missing', 'missing'],
    ['Build', 'now', 'now'],
    ['Report', '', ''],
  ]);
  assert.match(a.text('.agents'), /developer · Step 4: build the cartRuns the tests/);
  assert.match(a.text('.lost'), /token limit/);
  assert.match(a.text('.last'), /The developer works on it/);
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, agents: [], lost: undefined, problem: 'The folder is gone.' } });
  assert.equal(a.$('.agents'), null);
  assert.equal(a.$('.lost'), null);
  assert.match(a.text('.problem'), /folder is gone/);
  a.document.body.classList.add('inChat');
  a.connected(false);
  a.connected(true);
  assert.deepEqual(a.saw.at(-1), SHIP);
  // Back to the list, and to a chat.
  a.$('.row').click();
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'leave', run: SHIP });
  assert.equal(a.$('.runPage'), null);
  assert.ok(a.$('iframe'));
});

test('phone app: the page of a run leads to its chat, and a stopped one can be resumed there', async (t) => {
  const a = await app(t);
  const inChat: PhoneRun = { ...SHOP.runs[0], waits: true, chat: { window: 'w1', chat: 'c1' } };
  a.heard({ type: 'list', projects: [{ ...SHOP, runs: [inChat, SHOP.runs[1]] }] });
  a.$('.run').click();
  await wait();
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, chat: inChat.chat } });
  assert.match(a.text('.runPage'), /It waits for you in its chat/);
  a.heard({ type: 'list', projects: [{ ...SHOP, runs: [{ ...inChat, waits: undefined }] }] });
  assert.doesNotMatch(a.text('.runPage'), /It waits for you/);
  assert.equal(a.button('Resume'), undefined);
  a.button('Open its chat').click();
  await a.says({ type: 'ready' });
  assert.deepEqual(a.did.slice(-2), [
    { type: 'leave', run: SHIP },
    { type: 'open', chat: { window: 'w1', chat: 'c1' } },
  ]);

  a.heard({ type: 'list', projects: [SHOP] });
  [...a.document.querySelectorAll('.run')].find((r: any) => r.textContent.includes('Old'))!.dispatchEvent(new a.window.MouseEvent('click'));
  await wait();
  const old = { window: 'w1', run: 'r2' };
  // Nothing to press before its window said what it is.
  assert.equal(a.button('Resume'), undefined);
  a.heard({ type: 'run', run: old, view: { ...VIEW, title: 'Old', state: 'suspended', agents: [] } });
  a.answers.resume = () => 'It goes on in shop.';
  a.button('Resume').click();
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'resume', window: 'w1', run: 'r2' });
  assert.match(a.text('.runPage .said'), /It goes on in shop/);
  a.answers.resume = () => {
    throw new Error('it is still running');
  };
  a.button('Resume').click();
  await wait();
  assert.match(a.text('.runPage .said'), /still running/);
  a.heard({ type: 'run', run: old, view: { ...VIEW, title: 'Old', state: 'done', agents: [], said: 'All is done.' } });
  assert.match(a.text('.runPage'), /Finished/);
  assert.match(a.text('.last'), /All is done/);
  assert.equal(a.document.querySelectorAll('.runPage .actions button').length, 0);
});

test('phone app: the page of a run says why it can’t go on, and follows it to another window', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const a = await app(t);
  const open = async () => {
    a.$('.run').click();
    await new Promise(setImmediate);
  };
  await open();
  a.heard({ type: 'closed', run: SHIP, why: 'This run can’t be shown: it has another version of Antiphon. Restart both apps after an update' });
  assert.match(a.text('.news'), /This run can’t be shown: it has another version/);
  assert.match(a.text('.runPage'), /Works · Step 2 of 2: Build/);
  // The header has only one line for the title.
  assert.equal(a.text('.runPage h2'), 'Ship it');
  a.button('Open again').click();
  await new Promise(setImmediate);
  assert.deepEqual(a.did.at(-1), { type: 'open', run: SHIP });
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, state: 'suspended' } });
  assert.equal(a.$('.news').hidden, true);
  assert.ok(a.button('Resume'));

  // Its window is closed.
  a.heard({ type: 'list', projects: [{ ...SHOP, runs: [] }] });
  a.heard({ type: 'closed', run: SHIP, why: 'It was closed on your Mac.', soon: true });
  assert.match(a.text('.news'), /This run’s window was closed.*another window/);
  assert.equal(a.button('Resume'), undefined);
  assert.equal(steps(a).length, 5);
  t.mock.timers.tick(2000);
  a.heard({ type: 'list', projects: [{ ...SHOP, window: 'w2', runs: [{ ...SHOP.runs[0], window: 'w2' }] }] });
  await new Promise(setImmediate);
  const there = { window: 'w2', run: 'r1' };
  assert.deepEqual(a.did.at(-1), { type: 'open', run: there });
  a.heard({ type: 'run', run: there, view: { ...VIEW, state: 'suspended' } });
  assert.equal(a.$('.news').hidden, true);
  assert.ok(a.button('Resume'));

  a.heard({ type: 'closed', run: there, why: 'It was closed on your Mac.', soon: true });
  a.heard({ type: 'list', projects: [{ ...SHOP, runs: [] }] });
  t.mock.timers.tick(31_000);
  assert.match(a.text('.news'), /It was closed on your Mac\./);
  assert.equal(a.button('Resume'), undefined);
  assert.equal(steps(a).length, 5);
});

/** The page of the run "Ship it", with what its window says. */
async function runPage(t: Parameters<typeof app>[0], view: Partial<PhoneRunView> = {}) {
  const a = await app(t);
  a.$('.run').click();
  await wait();
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, ...view } });
  const press = async (label: string) => {
    a.button(label).click();
    await wait();
  };
  const did = () => a.did.filter((m) => m.type === 'do').map((m) => m.command);
  return { ...a, press, did };
}

const QUESTION = {
  kind: 'question' as const,
  id: 3,
  number: 1,
  total: 1,
  question: 'Which color?',
  header: 'Color',
  multiSelect: false,
  options: [
    { label: 'Red', description: '' },
    { label: 'Blue', description: '' },
  ],
};
const PERMISSION = { kind: 'permission' as const, id: 4, title: 'Run a command?', detail: 'Run the tests', command: 'npm test' };

test('phone app: a question of a run can be answered on its page, with an option, several, or Skip', async (t) => {
  const a = await runPage(t, { ask: QUESTION });
  assert.match(a.text('.runPage .ask'), /Which color\?.*Red.*Blue/);
  await a.press('Blue');
  await a.press('Skip');
  assert.deepEqual(a.did(), [
    { type: 'answerQuestion', id: 3, answer: 'Blue' },
    { type: 'answerQuestion', id: 3, answer: undefined },
  ]);
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, ask: { ...QUESTION, id: 5, multiSelect: true } } });
  const [red, blue] = a.document.querySelectorAll('.runPage .ask input') as HTMLInputElement[];
  red.click();
  // What is ticked stays while the page goes on.
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, said: 'Still waiting.', ask: { ...QUESTION, id: 5, multiSelect: true } } });
  blue.click();
  await a.press('Submit');
  assert.deepEqual(a.did().at(-1), { type: 'answerQuestion', id: 5, answer: 'Red, Blue' });
  a.heard({ type: 'run', run: SHIP, view: VIEW });
  assert.equal(a.text('.runPage .ask'), '');
});

test('phone app: a permission request of a run shows the whole command, with Allow only if this phone may, and never "always"', async (t) => {
  const a = await runPage(t, { ask: PERMISSION });
  assert.equal(a.text('.runPage .ask pre'), 'npm test');
  assert.equal(a.button('Allow'), undefined);
  await a.press('Deny');
  a.heard({ type: 'may', mayAllow: true, alerts: { key: KEY } });
  await a.press('Allow');
  assert.deepEqual(a.did(), [
    { type: 'answerPermission', id: 4, answer: 'no' },
    { type: 'answerPermission', id: 4, answer: 'yes' },
  ]);
  assert.equal(a.button('don'), undefined);
  // An edit is shown with its changes, and can only be denied.
  const edit = { id: 6, file: 'a.txt', rows: [{ kind: 'added' as const, text: 'two' }] };
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, ask: { ...PERMISSION, id: 6, command: undefined, title: 'Edit a.txt?' } }, edit });
  assert.match(a.text('.runPage .ask'), /a\.txt.*\+two.*Allow this on your Mac/);
  assert.equal(a.button('Allow'), undefined);
});

test('phone app: why the Mac didn’t take an answer is on the page', async (t) => {
  const a = await runPage(t, { ask: QUESTION });
  a.answers.do = () => {
    throw new Error('That was answered already.');
  };
  await a.press('Blue');
  assert.equal(a.text('.runPage .said'), 'That was answered already.');
});

/** Types into the box of the run's page, and sends it. */
async function write(a: Awaited<ReturnType<typeof runPage>>, text: string) {
  const box = a.$('.runPage textarea');
  box.value = text;
  box.dispatchEvent(new a.window.Event('input'));
  await a.press('Send');
}

test('phone app: own words in the box of a run answer its question, or go to its lead', async (t) => {
  const a = await runPage(t, { ask: QUESTION });
  await write(a, 'Green');
  assert.deepEqual(a.did(), [{ type: 'answerQuestion', id: 3, answer: 'Green' }]);
  assert.equal(a.$('.runPage textarea').value, '');
  a.heard({ type: 'run', run: SHIP, view: VIEW });
  await write(a, '   ');
  await write(a, 'Use the old logo');
  assert.deepEqual(a.did().slice(1), [{ type: 'send', text: 'Use the old logo' }]);
});

test('phone app: a message to a run that can’t go now stays in the box, also when the user leaves the page', async (t) => {
  const a = await runPage(t);
  a.answers.do = () => {
    throw new Error('It asks something. Answer that first.');
  };
  await write(a, 'Use the old logo');
  assert.equal(a.$('.runPage textarea').value, 'Use the old logo');
  assert.equal(a.text('.runPage .said'), 'It asks something. Answer that first.');
  // It opened just before, and the page knows now: the words are no answer to a permission.
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, ask: PERMISSION } });
  await write(a, 'yes');
  assert.equal(a.did().length, 1);
  assert.equal(a.text('.runPage .said'), 'It asks something. Answer that first.');
  a.button('‹').click();
  await wait();
  a.$('.run').click();
  await wait();
  assert.equal(a.$('.runPage textarea').value, 'yes');
});

test('phone app: a run in line, one that stopped and one in a chat have no box', async (t) => {
  const a = await runPage(t);
  const hasBox = (view: Partial<PhoneRunView>) => (a.heard({ type: 'run', run: SHIP, view: { ...VIEW, ...view } }), !!a.$('.runPage form:not([hidden]) textarea'));
  assert.deepEqual(
    [hasBox({}), hasBox({ state: 'waiting' }), hasBox({ state: 'queued' }), hasBox({ state: 'suspended' }), hasBox({ chat: { window: 'w1', chat: 'c1' } })],
    [true, true, false, false, false],
  );
});

test('phone app: Stop stops a run at once, and its page then has Resume', async (t) => {
  const a = await runPage(t, { state: 'queued' });
  a.window.confirm = () => assert.fail('it asks');
  await a.press('Stop');
  assert.deepEqual(a.did(), [{ type: 'interrupt' }]);
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, state: 'suspended' } });
  assert.equal(a.button('Stop'), undefined);
  assert.ok(a.button('Resume'));
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, chat: { window: 'w1', chat: 'c1' } } });
  assert.ok(a.button('Stop'));
});

/** What the user could press on the page of the run. */
const pressable = (a: Awaited<ReturnType<typeof runPage>>) =>
  [...a.document.querySelectorAll('.runPage :is(button, input, textarea)')].filter((e) => !e.matches(':disabled') && !e.closest('[hidden]')).map((e) => e.textContent || e.tagName);

test('phone app: while the window of a run is gone or the Mac is away, nothing on its page can be pressed', async (t) => {
  const a = await runPage(t, { ask: PERMISSION });
  a.heard({ type: 'may', mayAllow: true, alerts: { key: KEY } });
  assert.deepEqual(pressable(a), ['Allow', 'Deny', 'Stop', 'TEXTAREA', 'Send']);
  a.connected(false);
  assert.deepEqual(pressable(a), []);
  await a.press('Allow');
  assert.deepEqual(a.did(), []);
  assert.equal(a.text('.runPage .ask pre'), 'npm test');
  a.connected(true);
  assert.deepEqual(pressable(a), ['Allow', 'Deny', 'Stop', 'TEXTAREA', 'Send']);
  a.heard({ type: 'closed', run: SHIP, why: 'It was closed on your Mac.', soon: true });
  assert.deepEqual(pressable(a), []);
  a.heard({ type: 'closed', run: SHIP, why: 'This run can’t be shown.' });
  assert.deepEqual(pressable(a), []);
});

test('phone app: what is ticked and typed on the page of a run is still there when the line is back', async (t) => {
  const a = await runPage(t, { ask: { ...QUESTION, multiSelect: true } });
  const box = a.$('.runPage textarea');
  box.value = 'Green';
  box.dispatchEvent(new a.window.Event('input'));
  a.$('.runPage .ask input').click();
  a.connected(false);
  assert.deepEqual(pressable(a), []);
  a.connected(true);
  assert.deepEqual(pressable(a), ['INPUT', 'INPUT', 'Submit', 'Skip', 'Stop', 'TEXTAREA', 'Send']);
  assert.equal(box.value, 'Green');
  await a.press('Submit');
  assert.deepEqual(a.did(), [{ type: 'answerQuestion', id: 3, answer: 'Red' }]);
});

test('phone app: an answer that is on its way doesn’t make the card pressable while the line is lost', async (t) => {
  const a = await runPage(t, { ask: QUESTION });
  let arrive!: () => void;
  a.answers.do = () => new Promise<void>((r) => (arrive = r));
  await a.press('Blue');
  a.connected(false);
  arrive();
  await wait();
  assert.deepEqual(pressable(a), []);
});

test('phone app: what the page of a run said about an open question goes away with that question', async (t) => {
  const a = await runPage(t);
  a.answers.do = () => {
    throw new Error('It asks something. Answer that first.');
  };
  await write(a, 'Use the old logo');
  // The question that was in the way arrives after the word about it.
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, ask: QUESTION } });
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, said: 'Still waiting.', ask: QUESTION } });
  assert.equal(a.text('.runPage .said'), 'It asks something. Answer that first.');
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, ask: { ...QUESTION, id: 5 } } });
  assert.equal(a.text('.runPage .said'), '');
  await write(a, 'Green');
  a.heard({ type: 'run', run: SHIP, view: VIEW });
  assert.equal(a.text('.runPage .said'), '');
  // The Mac was hard to reach, so the phone adds to what it says.
  a.answers.do = () => {
    throw new Error('It asks something. Answer that first. That may have arrived all the same, so look before you do it again.');
  };
  await write(a, 'Green');
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, ask: QUESTION } });
  a.heard({ type: 'run', run: SHIP, view: VIEW });
  assert.equal(a.text('.runPage .said'), '');
});

test('phone app: that an answer came too late is still there when the next question arrives', async (t) => {
  const a = await runPage(t, { ask: QUESTION });
  a.answers.do = () => {
    throw new Error('That was answered already.');
  };
  await a.press('Blue');
  // The Mac refuses at once, and sends what it has now only a moment later.
  a.heard({ type: 'run', run: SHIP, view: { ...VIEW, ask: { ...QUESTION, id: 5 } } });
  assert.equal(a.text('.runPage .said'), 'That was answered already.');
  a.heard({ type: 'run', run: SHIP, view: VIEW });
  assert.equal(a.text('.runPage .said'), 'That was answered already.');
});

test('phone app: a phone that is removed forgets which headings were folded', async (t) => {
  const a = await app(t);
  a.heard({ type: 'list', projects: [{ ...SHOP, runs: RUNS }] });
  a.$('.runs summary').click();
  await wait();
  assert.match(a.window.localStorage.getItem('folds')!, /Running workflows/);
  a.heard({ type: 'removed' });
  assert.equal(a.window.localStorage.getItem('folds'), null);
});
