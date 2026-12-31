import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { commentsText } from '@antiphon/core/screen/comments';
import { NoComments, type LiveOptions } from '@antiphon/core/screen/commentHelper';
import { FarKeys } from '@antiphon/core/screen/far/keys';
import { FAR_VERSION, type FarQuestion } from '@antiphon/core/screen/far/messages';
import { nearScreen, userScreen } from '@antiphon/core/screen/userScreen';
import { otherApp, press } from '../helpers/app';
import { pretendMac, target, twoComputers } from '../helpers/farScreen';
import { COMMENTS, DONE, screenHelper } from '../helpers/screenComments';
import { infosOf, last } from '../helpers/together';
import { startWindow, until } from '../helpers/window';

// VS Code is connected to another computer: Antiphon runs there, and the screen is on the user's Mac. Both sides are here
// in one program, and what goes from one to the other is turned into text and back, as VS Code does it.

const text = (data: string) => Buffer.from(data, 'base64').toString();

test('over SSH: what the user chooses on their Mac is shared, and each picture goes over once', async () => {
  const { far, mac, wire } = twoComputers();
  const share = far.share();
  assert.equal(await share.look(), undefined, 'nothing is shared yet');
  const chosen = await far.choose();
  assert.deepEqual(chosen, { kind: 'window', id: 1, label: 'App: 1', bounds: target(1).bounds });
  share.start(chosen as never);
  const look = (await share.look())!;
  assert.ok(look.type === 'picture');
  assert.deepEqual([text(look.picture.data), look.label, look.pointer, look.target === chosen], ['one', 'App: 1 now', { x: 1, y: 2, width: 800, height: 600 }, true]);
  // The message with it didn't go out, so it is still new.
  assert.equal((await share.look())?.type, 'picture');
  share.sent(look);
  assert.equal((await share.look())?.type, 'same');
  share.forget();
  assert.equal((await share.look())?.type, 'picture');
  mac.shows = 'two';
  const next = (await share.look())!;
  assert.equal(next.type === 'picture' && text(next.picture.data), 'two');
  mac.shows = 'gone';
  assert.equal((await share.look())?.type, 'gone');
  share.dispose();
  assert.equal(await share.look(), undefined);
  assert.deepEqual(mac.did, ['share 1: start 1', 'share 1: forget', 'share 1: over']);
  assert.ok(!wire.join().includes(os.tmpdir()), 'no path of the Mac goes over');
});

test('over SSH: the other computer sees only what the user chose, and the window they are in', async () => {
  const it = twoComputers();
  const { far, eyes, mac } = it;
  const run = JSON.parse((await far.choose(), it.wire[0])).run as string;
  const ask = (what: string, about: object, version = FAR_VERSION) => eyes.ask({ version, run, what, with: about } as unknown as FarQuestion);
  assert.deepEqual(await ask('start', { share: 5, target: { kind: 'window', id: 2 } }), { no: 'failed', why: 'the user has not chosen that' });
  assert.deepEqual(await ask('start', { share: 5, target: { kind: 'screen', id: 1 } }), { no: 'failed', why: 'the user has not chosen that' });
  assert.deepEqual(await ask('live', { live: 5, target: { kind: 'window', id: 2 }, chat: 'x', texts: {} }), { no: 'failed', why: 'the user has not chosen that' });
  assert.deepEqual(await ask('look', { share: 5 }), { value: undefined });
  assert.deepEqual(await ask('constructor', {}), { no: 'version' });
  assert.deepEqual(await ask('hello', {}, 99), { no: 'version' });
  // A picture of the window needs no list, so the user has to be there.
  it.isInFront = false;
  assert.match(JSON.stringify(await ask('picture', {})), /go to this window first/);
  assert.deepEqual(mac.did, []);
  // Another start of Antiphon may not use what was chosen before.
  const again = await eyes.ask({ version: FAR_VERSION, run: 'other', what: 'start', with: { share: 1, target: { kind: 'window', id: 1 } } });
  assert.deepEqual(again, { no: 'failed', why: 'the user has not chosen that' });
});

test('over SSH: a screenshot is a file over there, and none is left on the Mac', async (t) => {
  const { far, mac } = twoComputers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'far-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'window.png');
  assert.equal(await far.picture(file), true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'the window');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.notEqual(mac.did[0], file);
  assert.equal(fs.existsSync(path.dirname(mac.did[0])), false);
  mac.writes = false;
  assert.equal(await far.picture(file), false, 'macOS does not allow it');
  mac.chooses = 'denied';
  assert.equal(await far.choose(), 'denied');
});

test('over SSH: what the Mac no longer shares counts as gone', async () => {
  const it = twoComputers();
  const share = it.far.share();
  share.start((await it.far.choose()) as never);
  // As when only Antiphon Screen was updated.
  it.eyes.dispose();
  assert.equal((await share.look())?.type, 'gone');
});

test('over SSH: a Mac that does not answer holds no message up', async () => {
  const { start, mac } = twoComputers();
  const far = start({ lookMs: 30 });
  const share = far.share();
  share.start((await far.choose()) as never);
  mac.sleeps = true;
  const look = await share.look();
  assert.deepEqual([look?.type, look?.type === 'failed' && look.error], ['failed', 'your Mac does not answer']);
});

/** The app on the Mac has the helper for comments. */
function withOverlay(t: TestContext, answers?: Parameters<typeof screenHelper>[1]) {
  const app = otherApp(t);
  const helper = screenHelper(t, answers);
  Object.assign(app.host, { root: helper.root });
  return Object.assign(twoComputers(), { app, helper });
}

test('over SSH: comments on the frozen screen arrive with their pictures', async (t) => {
  const { far, helper } = withOverlay(t);
  assert.deepEqual(await far.comments({ chat: 'Login · shop', texts: { send: 'Senden', add: 5 as never } }), COMMENTS);
  const freeze = helper.heard().find((h) => h !== 'end' && h.cmd === 'freeze') as { chat: string; texts: object };
  assert.deepEqual([freeze.chat, freeze.texts], ['Login · shop', { send: 'Senden' }]);
  helper.answer({ freeze: [{ event: 'cancelled', id: 1 }] });
  assert.equal(await far.comments({ chat: 'x', texts: {} }), undefined);
  helper.answer({ freeze: [{ event: 'error', id: 1, code: 'no_picture', message: 'the display is gone', unsent: '#1 a' }] });
  await assert.rejects(far.comments({ chat: 'x', texts: {} }), (err) => err instanceof NoComments && err.why === 'failed' && err.message === 'the display is gone' && err.unsent === '#1 a');
  helper.answer({ freeze: [{ event: 'error', id: 1, code: 'screen-recording' }] });
  await assert.rejects(far.comments({ chat: 'x', texts: {} }), (err) => err instanceof NoComments && err.why === 'denied');
});

const pointing = (more: Partial<LiveOptions> = {}) => {
  const got: unknown[] = [];
  const o: LiveOptions = { target: target(1), chat: 'a', texts: {}, ready: () => void got.push('ready'), said: (c) => void got.push(c), failed: (p) => void got.push([p.why, p.unsent]), ...more };
  return { got, o };
};
const commandsOf = (helper: ReturnType<typeof screenHelper>) => helper.heard().map((h) => (h === 'end' ? h : h.cmd));

test('over SSH: the user can point at what they share, until they stop', async (t) => {
  const { far, helper } = withOverlay(t);
  await far.choose();
  const { got, o } = pointing();
  const live = far.live(o);
  await until(() => got.length === 1, 'it is ready');
  helper.say(DONE);
  await until(() => got.length === 2, 'the comment');
  assert.deepEqual(got, ['ready', COMMENTS]);
  live.name('b');
  helper.say({ event: 'error', id: 1, code: 'no_picture', unsent: 'half' });
  await until(() => got.length === 3, 'the problem');
  assert.deepEqual(got[2], ['failed', 'half']);
  live.end();
  await until(() => commandsOf(helper).at(-1) === 'end', 'the overlay is gone');
  assert.deepEqual(commandsOf(helper), ['live', 'chat', 'cancel', 'end']);
  // It was sharing, and this ends at once.
  far.live(pointing().o).end(true);
  await until(() => commandsOf(helper).filter((c) => c === 'end').length === 2, 'the other one too');
});

test('over SSH: when Antiphon starts again, nothing of the one before stays on the screen, and no comment is lost', async (t) => {
  const it = withOverlay(t);
  const { far, helper } = it;
  const share = far.share();
  share.start((await far.choose()) as never);
  await share.look();
  const { got, o } = pointing();
  far.live(o);
  await until(() => got.length === 1, 'it is ready');
  // It is gone, and the user doesn't know that yet.
  it.listens = undefined;
  helper.say(DONE);
  await until(() => it.lost.length === 1, 'the user can copy it');
  assert.equal(it.lost[0], commentsText(COMMENTS));
  const next = it.start();
  // Before that one has said anything.
  helper.say(DONE);
  await until(() => it.lost.length === 2, 'it is for nobody');
  assert.equal(it.begun, 1);
  next.hello();
  await until(() => commandsOf(helper).at(-1) === 'end', 'the overlay is gone');
  assert.deepEqual([it.begun, it.mac.did.at(-1), got.length], [2, 'share 1: over', 1]);
});

test('over SSH: without the extension on the Mac, the user can install it, and it goes on', async (t) => {
  const app = otherApp(t);
  const it = twoComputers();
  it.isInstalled = false;
  // Not before the user wants something of it.
  it.far.hello();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([app.asked.length, it.debug.length], [0, 0]);
  assert.equal(await it.far.choose(), undefined, 'they did not want it');
  assert.match(app.shown()[0], /your screen is on your Mac.*Antiphon Screen/);
  app.answers.push(press('Install'));
  // VS Code needs a moment to start it.
  setTimeout(() => (it.isInstalled = true), 100);
  assert.equal(((await it.far.choose()) as { id: number }).id, 1);
  assert.equal(it.installs, 1);
  const slow = it.start({ startMs: 0 });
  it.isInstalled = false;
  app.answers.push(press('Install'));
  await assert.rejects(slow.comments({ chat: 'x', texts: {} }), /not running on your Mac yet\. Reload the window/);
});

test('over SSH: the extension on the Mac can come later, and is told that Antiphon is there', async () => {
  const it = twoComputers();
  assert.equal(it.begun, 0);
  assert.equal(it.far.heard({ event: 'here' }), true);
  await until(() => it.begun === 1, 'hello');
});

test('over SSH: two versions that don’t fit say so', async (t) => {
  otherApp(t);
  const it = twoComputers();
  it.eyes.ask = async () => ({ no: 'version' });
  await assert.rejects(it.far.choose(), /from different versions\. Update both extensions/);
  it.far.hello();
  await until(() => /different versions/.test(it.debug.join()), 'the log');
});

/** A window of VS Code that is connected to another computer. */
function farWindow(t: TestContext) {
  const mac = pretendMac();
  const it = twoComputers(mac);
  const w = startWindow(t, { has: { voice: false } });
  const helper = screenHelper(t);
  Object.assign(w.app.host, { root: helper.root, farScreen: it.far });
  w.window.commands.newChat();
  return { mac, w, helper, page: w.pages.at(-1)!.look(), chat: w.window.chats.all.at(-1)! };
}

test('over SSH: a whole window shares, comments and takes screenshots, and the agent gets the pictures', async (t) => {
  const { w, page, mac, chat, helper } = farWindow(t);
  assert.notEqual(userScreen(), nearScreen);
  page.say({ type: 'shareScreen' });
  await until(() => w.shown.sharing, 'the status bar says so');
  assert.match(w.shown.sharing!, /can see your screen/);
  await until(() => /Hold Control and Command/.test(infosOf(page.got)), 'the user can point');
  page.say({ type: 'send', text: 'What is this?' });
  await until(() => page.of('assistantEnd').length === 1, 'the answer');
  assert.match(infosOf(page.got), /App: 1 now/);
  page.say({ type: 'commentOnScreen' });
  await until(() => page.of('user').some((e) => e.text === commentsText(COMMENTS)), 'the comments');
  await until(() => page.of('assistantEnd').length === 2, 'the answer to them');
  assert.match(infosOf(page.got), /🖥 Picture sent: Chrome: Dashboard, with 3 comments and 2 close-ups/);
  page.say({ type: 'screenshot' });
  await until(() => JSON.stringify(last(page, 'attachments') ?? '').includes('Screenshot'), 'the screenshot');
  chat.opened!.stopSharing();
  await until(() => mac.did.at(-1) === 'share 1: over', 'the Mac hears it');
  assert.equal(w.shown.sharing, undefined);
  await until(() => commandsOf(helper).filter((c) => c === 'end').length === 2, 'nothing stays on the screen');
});

test('over SSH: what can’t work there says so', async (t) => {
  const { w } = farWindow(t);
  // The keys belong to the Mac, and this helper would be on the other computer.
  w.settings.commentShortcut = 'ctrl+cmd+c';
  w.window.settingsChanged((name) => name === 'antiphon.commentShortcut');
  await new Promise((r) => setTimeout(r, 100));
  w.window.commands.microphone();
  await until(() => w.app.shown().some((s) => /your microphone is on yours\. Write to your agent instead/.test(s)), 'no microphone');
  assert.equal(await w.hubView().ask('remote.allowScreenshots', { on: true }), true, 'macOS is not asked');
});

test('over SSH: the keys work in every app, and the comments go to the window that was used last', async (t) => {
  // A window of the Mac, with a chat.
  const w = startWindow(t, { settings: { commentShortcut: 'ctrl+cmd+c' } });
  const helper = screenHelper(t);
  Object.assign(w.app.host, { root: helper.root });
  w.window.commands.newChat();
  const page = w.pages.at(-1)!.look();
  const nearComments = () => page.of('user').filter((e) => e.text === commentsText(COMMENTS)).length;
  w.window.settingsChanged((name) => name === 'antiphon.commentShortcut');
  await until(() => commandsOf(helper).includes('shortcut'), 'the window has the keys');
  // And one that is connected to another computer.
  const at = { used: 5, comments: 0 };
  const keys = new FarKeys({ app: 'VS Code', keys: () => 'ctrl+cmd+c', usedAt: () => at.used, comment: () => void at.comments++, problem: assert.fail, debug() {}, command: helper.command });
  t.after(() => keys.dispose());
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(commandsOf(helper).filter((c) => c === 'shortcut').length, 1, 'only one has them');
  helper.say({ event: 'shortcut' });
  await until(() => at.comments === 1, 'the far window was used last');
  assert.equal(nearComments(), 0);
  w.usedAt['Test App'] = 9;
  helper.say({ event: 'shortcut' });
  await until(() => nearComments() === 1, 'now the near one was');
  assert.equal(at.comments, 1);
});

test('over SSH: the far window can have the keys, and passes a press on', async (t) => {
  const w = startWindow(t);
  const helper = screenHelper(t);
  Object.assign(w.app.host, { root: helper.root });
  w.window.commands.newChat();
  const page = w.pages.at(-1)!.look();
  const at = { used: 5, comments: 0 };
  const keys = new FarKeys({ app: 'VS Code', keys: () => 'ctrl+cmd+c', usedAt: () => at.used, comment: () => void at.comments++, problem: assert.fail, debug() {}, command: helper.command });
  t.after(() => keys.dispose());
  await until(() => commandsOf(helper).includes('shortcut'), 'it has them');
  helper.say({ event: 'shortcut' });
  await until(() => at.comments === 1, 'its own comments');
  w.usedAt['Test App'] = 9;
  w.window.used();
  await new Promise((r) => setTimeout(r, 500));
  helper.say({ event: 'shortcut' });
  await until(() => page.of('user').length === 1, 'those of the near window');
  assert.equal(at.comments, 1);
  // The others don't take it for a window with chats.
  const live = path.join(process.env.HOME!, '.antiphon/live');
  assert.equal(fs.readdirSync(live).filter((f) => f.endsWith('.json')).length, 1);
});
