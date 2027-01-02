import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { test, type TestContext } from 'node:test';
import { ScreenShare, type ShareTarget } from '@antiphon/core/screen/screenShare';
import { commentsText } from '@antiphon/core/screen/comments';
import { CommentShortcut, sameKeys } from '@antiphon/core/screen/commentShortcut';
import { sharedDir } from '@antiphon/core/live/files';
import { OwnerLease } from '@antiphon/core/live/lease';
import { wishAt } from '@antiphon/core/together/door';
import { otherApp } from '../helpers/app';
import { COMMENTS, DONE, MESSAGES, MOMENTS, screenHelper } from '../helpers/screenComments';
import { infosOf, last, twoWindows, type Looks } from '../helpers/together';
import { startWindow, until } from '../helpers/window';

// Comments on the screen in whole windows. The overlay is a stand-in, and the user comments at once.

const TEXT = commentsText(COMMENTS);
const sentIn = (page: Looks) => page.of('user').filter((e) => e.text === TEXT).length;
const commandsOf = (helper: ReturnType<typeof screenHelper>) => helper.heard().flatMap((h) => (h === 'end' ? [] : [h.cmd]));

/** A window with a chat, in an app that has the helper. */
function withHelper(t: TestContext, o: { settings?: Record<string, unknown>; answers?: Parameters<typeof screenHelper>[1] } = {}) {
  const w = startWindow(t, { settings: o.settings });
  const helper = screenHelper(t, o.answers);
  Object.assign(w.app.host, { root: helper.root });
  w.window.commands.newChat();
  return { ...w, helper, chat: w.window.chats.all.at(-1)!, here: w.pages.at(-1)!.look() };
}

test('comments in a window: the button and the command send them to the chat, as one message', async (t) => {
  const w = withHelper(t);
  const { shows } = w.pages.at(-1)!;
  w.here.say({ type: 'commentOnScreen' });
  await until(() => sentIn(w.here) === 1, 'the comments');
  await until(() => w.here.of('assistantEnd').length === 1, 'the answer');
  w.window.commands.commentOnScreen();
  await until(() => sentIn(w.here) === 2, 'those of the command');
  assert.equal(w.pages.at(-1)!.shows, shows + 2, 'the user sees where they went');
  const [, freeze] = w.helper.heard() as { chat: string }[];
  assert.match(freeze.chat, / · project$/);
  assert.match(infosOf(w.here.got), /🖥 Picture sent: Chrome: Dashboard, with 3 comments and 2 close-ups/);
});

test('comments in a window: several pictures are one message, and the chat says how many, and which windows they show', async (t) => {
  const w = withHelper(t);
  w.chat.commented(MOMENTS);
  await until(() => w.here.of('assistantEnd').length === 1, 'the answer');
  assert.deepEqual(
    w.here.of('user').map((e) => e.text),
    ['#1 one\n#2 two\n#3 three'],
  );
  assert.match(infosOf(w.here.got), /🖥 3 pictures sent: Chrome: Dashboard, Notes: To do, with 3 comments and 2 close-ups/);
  const [, second] = MOMENTS.more!;
  w.chat.commented({ ...COMMENTS, crops: [], more: [{ ...second, window: '', crops: [] }] });
  await until(() => w.here.of('assistantEnd').length === 2, 'the second answer');
  assert.match(infosOf(w.here.got), /🖥 2 pictures sent: Chrome: Dashboard, your screen, with 4 comments and 0 close-ups/);
});

test('comments in a window: they are not lost with a chat that was closed meanwhile', async (t) => {
  const w = withHelper(t);
  w.pages.at(-1)!.close();
  await until(() => !w.window.chats.all.includes(w.chat), 'it is closed');
  w.app.answers.push((asked) => asked.actions[0]);
  w.chat.commented(COMMENTS);
  await until(() => w.app.did.some(([what]) => what === 'copy'), 'the copy');
  assert.match(w.app.shown().at(-1)!, /The chat was closed, so your comments were not sent/);
  assert.deepEqual(w.app.did.at(-1), ['copy', TEXT]);
});

test('comments in a window: broken ones are refused, and the user hears of it', async (t) => {
  const w = withHelper(t);
  w.here.say({ type: 'comments', comments: { ...COMMENTS, comments: [] } });
  await until(() => /Your comments were not sent/.test(infosOf(w.here.got) + w.app.shown().join() + w.app.errors.join()), 'the note');
  assert.equal(w.here.of('user').length, 0);
});

test('comments in a window: a chat that runs in another window takes them too', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  Object.assign(w.app.host, { root: screenHelper(t).root });
  const there = await w.follow();
  await until(() => last(there, 'shared')?.runsIn, 'it is shown there');
  there.say({ type: 'commentOnScreen' });
  await until(() => sentIn(there) === 1 && sentIn(w.here) === 1, 'the comments in both');
  assert.equal(w.app.shown().length, 0);
  // A part without a comment waits in both, for a message from either.
  there.say({ type: 'grab', part: COMMENTS });
  await until(() => last(there, 'attachments')?.items.length === 1 && last(w.here, 'attachments')?.items.length === 1, 'the part in both');
});

const window = (id: number): ShareTarget => ({ kind: 'window', id, label: `App: ${id}`, bounds: {} }) as ShareTarget;

test('comments in a window: while a chat shares something, the user can point at it', async (t) => {
  const w = withHelper(t, { answers: { live: [{ event: 'live', id: 1 }, DONE] } });
  const live = () => w.helper.heard().filter((h) => h !== 'end' && h.cmd === 'live') as { window: number }[];
  w.chat.opened!.startSharing(window(1));
  await until(() => sentIn(w.here) === 1, 'the comment');
  assert.match(infosOf(w.here.got), /Hold Control and Command, and click something that you share/);
  // The same window with another title needs no new helper, and another window does.
  w.chat.opened!.startSharing({ ...window(1), label: 'App: other page' });
  w.chat.opened!.startSharing(window(2));
  await until(() => live().length === 2, 'the other one');
  assert.deepEqual(
    live().map((l) => l.window),
    [1, 2],
  );
  await until(() => w.helper.heard().filter((h) => h === 'end').length === 1, 'the first one ended');
  w.chat.opened!.stopSharing();
  await until(() => w.helper.heard().filter((h) => h === 'end').length === 2, 'it ended with sharing');
});

test('comments in a window: while sharing, the box has the title that the chat has now', async (t) => {
  // On a Mac it would see that there is no such window, and stop sharing.
  t.mock.method(ScreenShare.prototype, 'look', async () => undefined);
  const w = withHelper(t);
  w.chat.opened!.startSharing(window(1));
  await until(() => commandsOf(w.helper).includes('live'), 'the helper');
  const names = () => w.helper.heard().flatMap((h) => (h !== 'end' && 'chat' in h ? [h.chat] : []));
  assert.doesNotMatch(names()[0], /Fix the login/);
  w.here.say({ type: 'send', text: 'Fix the login' });
  await until(() => /^Fix the login · project$/.test(names().at(-1)!), 'the title');
  await until(() => w.here.of('assistantEnd').length === 1, 'the answer');
  // Another conversation in the same tab.
  w.chat.opened!.newSession();
  await until(() => names().at(-1) === names()[0], 'the new one');
});

const FROZE = { event: 'frozen', id: 2 };
const SENT = { ...DONE, id: 2, frozen: true };
const OVER = { event: 'cancelled', id: 2 };
/** The user attached the picture, which waits. */
const ATTACHED = [FROZE, { event: 'draft', id: 2, unsent: '#1 one' }];

test('comments in a window: freezing again adds to what waits of the chat, and another chat has its own', async (t) => {
  const w = withHelper(t, { answers: { freeze: ATTACHED } });
  const count = (cmd: string) => commandsOf(w.helper).filter((c) => c === cmd).length;
  const first = { here: w.here, shows: w.pages.at(-1)!.shows };
  first.here.say({ type: 'commentOnScreen' });
  await until(() => count('freeze') === 1, 'the first picture');
  w.window.commands.newChat();
  const second = { page: w.pages.at(-1)!, here: w.pages.at(-1)!.look() };
  const { shows } = second.page;
  w.helper.answer({ freeze: [FROZE, SENT, OVER] });
  second.here.say({ type: 'commentOnScreen' });
  await until(() => sentIn(second.here) === 1, 'those of the other chat');
  assert.equal(sentIn(first.here), 0);
  assert.deepEqual([count('check'), second.page.shows], [2, shows + 1]);
  first.here.say({ type: 'commentOnScreen' });
  await until(() => sentIn(first.here) === 1, 'those of the first chat');
  assert.deepEqual([count('check'), count('freeze'), sentIn(second.here)], [2, 3, 1]);
});

test('comments in a window: while a chat shares, freezing adds to what waits of sharing', async (t) => {
  t.mock.method(ScreenShare.prototype, 'look', async () => undefined);
  const w = withHelper(t, { answers: { live: [{ event: 'live', id: 1 }], freeze: ATTACHED } });
  w.chat.opened!.startSharing(window(1));
  await until(() => commandsOf(w.helper).includes('live'), 'the helper');
  w.here.say({ type: 'commentOnScreen' });
  await until(() => commandsOf(w.helper).includes('freeze'), 'asked');
  assert.deepEqual(commandsOf(w.helper), ['live', 'freeze']);
});

test('comments in a window: a picture that waits on a frozen screen goes by the new title, and is not lost when the window closes', async (t) => {
  const w = withHelper(t, { answers: { freeze: ATTACHED } });
  w.here.say({ type: 'commentOnScreen' });
  await until(() => commandsOf(w.helper).includes('freeze'), 'asked');
  const renamed = () => w.helper.heard().some((h) => h !== 'end' && h.cmd === 'chat' && /^Fix the login/.test(h.chat));
  w.here.say({ type: 'send', text: 'Fix the login' });
  await until(renamed, 'the helper is told');
  await until(() => w.here.of('assistantEnd').length === 1, 'the answer');
  await w.window.leave();
  w.window.dispose();
  await until(() => w.helper.heard().includes('end'), 'it ended');
  w.app.answers.push((asked) => asked.actions[0]);
  const again = w.start();
  t.after(async () => {
    await again.leave();
    again.dispose();
  });
  await until(() => w.app.did.some(([what]) => what === 'copy'), 'the copy');
  assert.deepEqual(w.app.did.at(-1), ['copy', '#1 one']);
});

test('comments in a window: if the screen can’t freeze, the user hears why, and what waits stays', async (t) => {
  // What waits is said first, so it has arrived once the user hears of the error.
  const w = withHelper(t, { answers: { freeze: [ATTACHED[1], { event: 'error', id: 2, code: 'screen-recording' }] } });
  w.here.say({ type: 'commentOnScreen' });
  await until(() => /doesn’t let you comment on your screen yet/.test(w.app.shown().join()), 'the note');
  assert.ok(!w.helper.heard().includes('end'));
  await w.window.leave();
  w.window.dispose();
  w.app.answers.push((asked) => asked.actions[0]);
  const again = w.start();
  t.after(async () => {
    await again.leave();
    again.dispose();
  });
  await until(() => w.app.did.some(([what]) => what === 'copy'), 'the copy');
  assert.deepEqual(w.app.did.at(-1), ['copy', '#1 one']);
});

/** The user attached the picture. The problem is said after it, so once the user hears of it, the picture has arrived. */
const attached = (unsent: string) => [FROZE, { event: 'draft', id: 2, unsent }, { event: 'error', id: 2, code: 'macos' }];
const heardOfProblem = (shown: string[]) => shown.filter((s) => /need macOS 14/.test(s)).length;

test('comments in a window: a picture that was frozen before sharing stays, and freezing goes to the helper of sharing', async (t) => {
  t.mock.method(ScreenShare.prototype, 'look', async () => undefined);
  // The helper of sharing ends when sharing does, so what it had is given back.
  const w = withHelper(t, { answers: { freeze: attached('#1 one'), live: [{ event: 'live', id: 1 }], cancel: ['exit'] } });
  w.here.say({ type: 'commentOnScreen' });
  await until(() => heardOfProblem(w.app.shown()) === 1, 'the first picture waits');
  w.chat.opened!.startSharing(window(1));
  await until(() => commandsOf(w.helper).includes('live'), 'the helper of sharing');
  w.helper.answer({ freeze: attached('#1 two'), cancel: ['exit'] });
  w.here.say({ type: 'commentOnScreen' });
  await until(() => heardOfProblem(w.app.shown()) === 2, 'the second picture waits');
  w.app.answers.push((asked) => asked.actions[0]);
  w.chat.opened!.stopSharing();
  await until(() => w.app.did.some(([what]) => what === 'copy'), 'the copy');
  assert.deepEqual(w.app.did.at(-1), ['copy', '#1 two']);
  // Only the helper of the first picture is left, and it can still send it.
  w.helper.say(SENT);
  await until(() => sentIn(w.here) === 1, 'the first picture');
});

test('comments in a window: each window has its own pictures that wait', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  const helper = screenHelper(t, { freeze: attached('#1 one') });
  Object.assign(w.app.host, { root: helper.root });
  w.here.say({ type: 'commentOnScreen' });
  await until(() => heardOfProblem(w.app.shown()) === 1, 'the first picture waits');
  w.two.commands.newChat();
  const there = w.pages.at(-1)!.look();
  helper.answer({ freeze: attached('#1 two') });
  there.say({ type: 'commentOnScreen' });
  await until(() => heardOfProblem(w.app.shown()) === 2, 'the second picture waits');
  await w.two.leave();
  w.two.dispose();
  await until(() => helper.heard().includes('end'), 'its helper ended');
  // Only the helper of the first window is left.
  helper.say(SENT);
  await until(() => sentIn(w.here) === 1, 'the first picture');
  assert.equal(sentIn(there), 0);
  w.app.answers.push((asked) => asked.actions[0]);
  w.open('Third App');
  await until(() => w.app.did.some(([what]) => what === 'copy'), 'the copy');
  assert.deepEqual(w.app.did.at(-1), ['copy', '#1 two']);
});

const LIVE = { event: 'live', id: 1 };

test('comments in a window: after a frozen screen that brought nothing, a live comment doesn’t show the chat', async (t) => {
  t.mock.method(ScreenShare.prototype, 'look', async () => undefined);
  const cases = {
    cancelled: [FROZE, OVER],
    'busy with another chat': [{ event: 'error', id: 2, code: 'busy' }],
  };
  for (const [how, freeze] of Object.entries(cases)) {
    const w = withHelper(t, { answers: { freeze, live: [LIVE, DONE] } });
    const page = w.pages.at(-1)!;
    const { shows } = page;
    w.here.say({ type: 'commentOnScreen' });
    // A cancelled one ends. Of a busy one the user hears nothing, as the other one is in front of them.
    await until(() => (how === 'cancelled' ? w.helper.heard().includes('end') : commandsOf(w.helper).includes('freeze')), how);
    w.chat.opened!.startSharing(window(1));
    await until(() => sentIn(w.here) === 1, 'the live comment');
    assert.equal(page.shows, shows, how);
  }
});

test('comments in a window: only what holds a picture of a frozen screen shows the chat', async (t) => {
  t.mock.method(ScreenShare.prototype, 'look', async () => undefined);
  const w = withHelper(t, { answers: { freeze: ATTACHED, live: [LIVE, DONE] } });
  const page = w.pages.at(-1)!;
  const { shows } = page;
  w.here.say({ type: 'commentOnScreen' });
  await until(() => commandsOf(w.helper).includes('freeze'), 'asked');
  w.chat.opened!.startSharing(window(1));
  await until(() => sentIn(w.here) === 1, 'the live comment');
  assert.equal(page.shows, shows);
  // Only the helper of the frozen screen is left to speak.
  w.chat.opened!.stopSharing();
  await until(() => w.helper.heard().includes('end'), 'the other one ended');
  w.helper.say(SENT);
  await until(() => sentIn(w.here) === 2, 'the frozen one');
  assert.equal(page.shows, shows + 1);
});

test('comments in a window: live and frozen pictures in one message show the chat', async (t) => {
  t.mock.method(ScreenShare.prototype, 'look', async () => undefined);
  const w = withHelper(t, { answers: { live: [LIVE, { ...MOMENTS, event: 'done', id: 1 }] } });
  const page = w.pages.at(-1)!;
  const { shows } = page;
  w.chat.opened!.startSharing(window(1));
  await until(() => w.here.of('user').length === 1, 'the message');
  assert.equal(page.shows, shows + 1);
});

test('comments in a window: when it closes, the box is gone at once', async (t) => {
  for (const close of ['dispose', 'leave'] as const) {
    // The user is writing, so without that the helper would wait for them.
    const w = withHelper(t, { answers: { cancel: [] } });
    w.chat.opened!.startSharing(window(1));
    await until(() => commandsOf(w.helper).includes('live'), 'the helper');
    // Sharing something else lets them finish, but only while the window is there.
    w.chat.opened!.startSharing(window(2));
    await until(() => commandsOf(w.helper).filter((c) => c === 'live').length === 2, 'the other one');
    assert.ok(!w.helper.heard().includes('end'));
    void w.window[close]();
    await until(() => w.helper.heard().filter((h) => h === 'end').length === 2, `both ended with ${close}`);
    assert.equal(commandsOf(w.helper).filter((c) => c === 'cancel').length, 1);
  }
});

test('comments in a window: what waited when it closed is offered again when it opens, until the user has answered', async (t) => {
  const closed = /Antiphon was closed before your comments were sent/;
  // The helper says what waits in it, and then that it is there, so the hint shows that both arrived.
  const w = withHelper(t, {
    answers: {
      live: [
        { event: 'draft', id: 1, unsent: '#1 one\n#2 two' },
        { event: 'live', id: 1 },
      ],
    },
  });
  w.chat.opened!.startSharing(window(1));
  await until(() => /Hold Control and Command/.test(infosOf(w.here.got)), 'what waits');
  await w.window.leave();
  w.window.dispose();
  assert.equal(w.app.shown().length, 0);
  w.app.answers.push((asked) => asked.actions[0]);
  const again = w.start();
  let third: typeof again | undefined;
  t.after(async () => {
    for (const other of [again, third]) {
      await other?.leave();
      other?.dispose();
    }
  });
  await until(() => w.app.did.some(([what]) => what === 'copy'), 'the copy');
  assert.match(w.app.shown().at(-1)!, closed);
  assert.deepEqual(w.app.did.at(-1), ['copy', '#1 one\n#2 two']);
  await again.leave();
  again.dispose();
  third = w.start();
  assert.equal(w.app.shown().filter((s) => closed.test(s)).length, 1);
});

test('comments in a window: pictures that still wait after sharing ended go by the chat’s new title', async (t) => {
  const w = withHelper(t, { answers: { live: [], cancel: [] } });
  w.chat.opened!.startSharing(window(1));
  await until(() => commandsOf(w.helper).includes('live'), 'the helper');
  w.chat.opened!.startSharing(window(2));
  await until(() => commandsOf(w.helper).filter((c) => c === 'live').length === 2, 'the other one');
  const renamed = () => w.helper.heard().filter((h) => h !== 'end' && h.cmd === 'chat' && /^Fix the login/.test(h.chat));
  w.here.say({ type: 'send', text: 'Fix the login' });
  await until(() => renamed().length === 2, 'both are told');
});

test('comments in a window: several pictures are not lost with a chat that was closed meanwhile', async (t) => {
  const w = withHelper(t);
  w.pages.at(-1)!.close();
  await until(() => !w.window.chats.all.includes(w.chat), 'it is closed');
  w.app.answers.push((asked) => asked.actions[0]);
  w.chat.commented(MOMENTS);
  await until(() => w.app.did.some(([what]) => what === 'copy'), 'the copy');
  assert.deepEqual(w.app.did.at(-1), ['copy', '#1 one\n#2 two\n#3 three']);
});

test('comments in a window: if pointing can’t work while sharing, the user hears why, and no hint', async (t) => {
  const error = (code: string) => ({ event: 'error', id: 1, code });
  const w = withHelper(t, { answers: { live: [error('screen-recording'), error('no_picture')] } });
  w.chat.opened!.startSharing(window(1));
  await until(() => /can’t take a picture of what you share/.test(infosOf(w.here.got)), 'the note');
  assert.match(w.app.shown().join('\n'), /doesn’t let you comment on your screen yet/);
  assert.doesNotMatch(infosOf(w.here.got), /Hold Control and Command/);
  // Not again each time that something is shared.
  const { length } = w.app.shown();
  w.chat.opened!.startSharing(window(2));
  await until(() => infosOf(w.here.got).match(/can’t take a picture/g)!.length === 2, 'the note about the other window');
  assert.equal(w.app.shown().length, length);
});

test('comments in a window: if the last window can’t take them, the one before it does', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  const third = w.open('Third App').window;
  const helper = screenHelper(t);
  Object.assign(w.app.host, { root: helper.root });
  // The third one has the keys, and was used first. The second one was used last, but its door leads nowhere.
  Object.assign(w.usedAt, { 'Other App': 30, 'Test App': 20, 'Third App': 10 });
  for (const x of [w.window, w.two, third]) x.used();
  await new Promise((r) => setTimeout(r, 500));
  w.settings.commentShortcut = 'ctrl+cmd+c';
  third.settingsChanged((name) => name === 'antiphon.commentShortcut');
  await until(() => commandsOf(helper).includes('shortcut'), 'it has them');
  fs.rmSync(w.doorOf('Other App'));
  helper.say({ event: 'shortcut' });
  await until(() => sentIn(w.here) === 1, 'the comments in the one before');
});

test('comments in a window: the shortcut opens one overlay, for the window that was used last', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  const helper = screenHelper(t);
  Object.assign(w.app.host, { root: helper.root });
  w.settings.commentShortcut = 'ctrl+cmd+c';
  for (const x of [w.window, w.two]) x.settingsChanged((name) => name === 'antiphon.commentShortcut');
  await until(() => commandsOf(helper).includes('shortcut'), 'one of them holds it');
  w.two.commands.newChat();
  const there = w.pages.at(-1)!.look();
  const rounds = [
    ['Other App', there, w.here],
    ['Test App', w.here, there],
  ] as const;
  for (const [i, [name, to, other]] of rounds.entries()) {
    w.usedAt[name] = 10 + i;
    for (const x of [w.window, w.two]) x.used();
    // Until the others know.
    await new Promise((r) => setTimeout(r, 500));
    const before = sentIn(other);
    helper.say({ event: 'shortcut' });
    await until(() => sentIn(to) === 1, `the comments in ${name}`);
    assert.equal(sentIn(other), before);
  }
  assert.deepEqual(
    ['shortcut', 'freeze'].map((cmd) => commandsOf(helper).filter((c) => c === cmd).length),
    [1, 2],
  );
  // Without keys, nobody listens.
  w.settings.commentShortcut = '';
  for (const x of [w.window, w.two]) x.settingsChanged((name) => name === 'antiphon.commentShortcut');
  await until(() => helper.heard().filter((h) => h === 'end').length === 3, 'it ended');
});

test('comments in a window: another window can ask for them', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  Object.assign(w.app.host, { root: screenHelper(t).root });
  await wishAt(w.doorOf('Test App'), { do: 'comment' });
  await until(() => sentIn(w.here) === 1, 'the comments');
  await assert.rejects(wishAt('/none', { do: 'comment' }));
});

const keys = (t: TestContext, window: string, helper: ReturnType<typeof screenHelper>, wanted = 'ctrl+cmd+c', more: { again?: number; worked?: number } = {}) => {
  const it = { keys: wanted, presses: 0, problems: [] as string[] };
  const shortcut = new CommentShortcut({
    window,
    keys: () => it.keys,
    pressed: () => void it.presses++,
    problem: (text) => void it.problems.push(text),
    debug() {},
    command: helper.command,
    every: 30,
    ...more,
  });
  t.after(() => shortcut.dispose());
  shortcut.refresh();
  return Object.assign(it, { shortcut });
};

test('comments: one window holds the keys, and the next one takes them over', async (t) => {
  otherApp(t);
  const helper = screenHelper(t);
  const held = () => commandsOf(helper).length;
  const one = keys(t, 'one', helper);
  await until(() => held() === 1, 'the first one');
  const two = keys(t, 'two', helper, 'Cmd+Ctrl+C');
  const three = keys(t, 'three', helper, 'ctrl+cmd+d');
  await until(() => held() === 2, 'other keys are free');
  three.shortcut.dispose();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(held(), 2);
  helper.say({ event: 'shortcut' });
  await until(() => one.presses === 1, 'the press');
  one.shortcut.dispose();
  await until(() => held() === 3, 'the other window');
  helper.say({ event: 'shortcut' });
  await until(() => two.presses === 1, 'the press there');
  assert.equal(one.presses, 1);
});

test('comments: a helper for the keys that ends is started again, but not without end', async (t) => {
  otherApp(t);
  const helper = screenHelper(t, { shortcut: ['exit'] });
  const started = () => commandsOf(helper).length;
  keys(t, 'one', helper, undefined, { again: 10 });
  await until(() => started() === 5, 'five times');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(started(), 5);
  // The window lost the keys, as after a long sleep, and gets them again: that is a new beginning.
  const other = new OwnerLease(sharedDir('live', 'shortcuts', Buffer.from(sameKeys('ctrl+cmd+c')).toString('hex')), 'two', { now: () => Date.now() + 3_600_000, staleMs: 1 });
  assert.ok(other.tick());
  await new Promise((r) => setTimeout(r, 150));
  other.release();
  await until(() => started() === 10, 'five more');
  // One that worked for a while doesn't count.
  const steady = screenHelper(t, { shortcut: ['exit'] });
  const it = keys(t, 'three', steady, 'ctrl+cmd+d', { again: 10, worked: -1 });
  await until(() => commandsOf(steady).length > 6, 'more than five');
  it.shortcut.dispose();
});

test('comments: keys that can’t be used are named', async (t) => {
  otherApp(t);
  const error = (code: string) => ({ shortcut: [{ event: 'error', code }] });
  const bad = keys(t, 'a', screenHelper(t, error('no_shortcut')), 'c');
  await until(() => bad.problems.length, 'the note');
  assert.match(bad.problems[0], /“c” is no shortcut that works in every app\. Write one such as ctrl\+cmd\+c in the setting antiphon\.commentShortcut/);
  const taken = keys(t, 'b', screenHelper(t, error('shortcut_taken')), 'cmd+space');
  await until(() => taken.problems.length, 'the other note');
  assert.match(taken.problems[0], /Another app keeps cmd\+space for itself/);
  assert.ok(MESSAGES.toHelper.some((m) => m.cmd === 'shortcut'));
});
