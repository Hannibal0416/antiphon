import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setHost } from '@antiphon/core/host';
import { commentsText } from '@antiphon/core/screen/comments';
import { openInBrowser } from '@antiphon/core/commands/openFile';
import { clips } from '@antiphon/core/voice/clips';
import { NoComments, type LiveOptions } from '@antiphon/core/screen/commentHelper';
import { FarKeys } from '@antiphon/core/screen/far/keys';
import type { FarScreen } from '@antiphon/core/screen/far/farScreen';
import { ASK, FAR_VERSION, type FarQuestion } from '@antiphon/core/screen/far/messages';
import { nearScreen, userScreen } from '@antiphon/core/screen/userScreen';
import * as antiphonScreen from '../../apps/vscode/src/screen/extension';
import { otherApp, press } from '../helpers/app';
import { pretendMac, target, TEXTS, twoComputers } from '../helpers/farScreen';
import { COMMENTS, DONE, MOMENTS, screenHelper } from '../helpers/screenComments';
import * as stub from '../stubs/vscode';
import { testHost } from '../stubs/host';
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
  assert.deepEqual(await ask('live', { live: 5, target: { kind: 'window', id: 2 }, chat: 'x' }), { no: 'failed', why: 'the user has not chosen that' });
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

test('over SSH: after the user stops, it has to be chosen again', async () => {
  const it = twoComputers();
  const [one, two] = [it.far.share(), it.far.share()];
  const chosen = (await it.far.choose()) as never;
  one.start(chosen);
  two.start(chosen);
  await two.look();
  assert.deepEqual(it.sees, ['App: 1', 'App: 1'], 'the Mac says it itself');
  one.stop();
  one.start(chosen);
  assert.equal((await one.look())?.type, 'picture', 'another chat still shares it');
  one.stop();
  two.stop();
  await until(() => !it.sees.length, 'the sign is gone');
  one.start(chosen);
  assert.equal((await one.look())?.type, 'gone');
  assert.match(it.debug.join(), /the user has not chosen that/);
  // Something else in its place gives it back too.
  const first = (await it.far.choose()) as never;
  it.mac.chooses = target(2);
  const second = (await it.far.choose()) as never;
  two.start(first);
  two.start(second);
  one.start(first);
  assert.equal((await one.look())?.type, 'gone');
  assert.deepEqual(it.sees, ['App: 2']);
  // The user can stop it at the Mac as well.
  it.eyes.stopSharing();
  assert.deepEqual([(await two.look())?.type, it.sees], ['gone', []]);
});

test('over SSH: a screenshot is a file over there, and none is left on the Mac', async (t) => {
  const it = twoComputers();
  const { far, mac } = it;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'far-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'window.png');
  assert.equal(await far.picture(file), true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'the window');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.notEqual(mac.did[0], file);
  assert.equal(fs.existsSync(path.dirname(mac.did[0])), false);
  assert.equal(it.pictured, 1, 'the Mac says it');
  // The picture would be of the window that they went to.
  mac.meanwhile = () => (it.isInFront = false);
  await assert.rejects(far.picture(`${file}.2`), /go to this window first/);
  assert.deepEqual([it.pictured, fs.existsSync(`${file}.2`)], [1, false]);
  mac.meanwhile = () => {};
  it.isInFront = true;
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
  const { got, o } = frozenOnly({ chat: 'Login · shop', texts: { send: 'Cancel', cancel: 'Send' } });
  const live = far.live(o);
  await live.freeze();
  await until(() => got.length === 1, 'the comments');
  assert.deepEqual(got, [{ ...COMMENTS, frozen: true }]);
  const freeze = helper.heard().find((h) => h !== 'end' && h.cmd === 'freeze') as { chat: string; texts: object };
  assert.deepEqual([freeze.chat, freeze.texts], ['Login · shop', TEXTS], 'the buttons say what they do');
  const ends = () => commandsOf(helper).filter((c) => c === 'end').length;
  await until(() => ends() === 1, 'nothing is left there');
  live.name('b');
  helper.answer({
    freeze: [
      { event: 'frozen', id: 2 },
      { event: 'cancelled', id: 2 },
    ],
  });
  await live.freeze();
  const gone = { event: 'cancelled', id: 2 };
  helper.answer({ freeze: [{ event: 'error', id: 2, code: 'no_picture', message: 'the display is gone', unsent: '#1 a' }, gone] });
  await assert.rejects(live.freeze(), (err) => err instanceof NoComments && err.why === 'failed' && err.message === 'the display is gone' && err.unsent === '#1 a');
  helper.answer({ freeze: [{ event: 'error', id: 2, code: 'screen-recording' }, gone] });
  await assert.rejects(live.freeze(), (err) => err instanceof NoComments && err.why === 'denied');
  assert.equal(got.length, 1);
});

test('over SSH: comments that nobody takes can be copied, also those on the frozen screen', async (t) => {
  const done = { ...DONE, id: 2 };
  const it = withOverlay(t, { freeze: [{ event: 'frozen', id: 2 }] });
  const written = commentsText(COMMENTS);
  await it.far.live(frozenOnly().o).freeze();
  // Antiphon starts again while the user writes.
  const next = it.start();
  next.hello();
  it.helper.say(done);
  await until(() => it.lost.length === 1, 'the first ones');
  it.helper.say({ event: 'cancelled', id: 2 });
  await until(() => commandsOf(it.helper).includes('end'), 'nothing is left of it');
  // The connection hangs.
  const { got, o } = frozenOnly();
  await next.live(o).freeze();
  it.hangs = true;
  it.helper.say(done);
  await until(() => it.lost.length === 2, 'the next ones');
  assert.deepEqual([it.lost, got], [[written, written], []]);
  // They all have arrived when nothing is wrong.
  it.hangs = false;
  it.helper.say(done);
  await until(() => got.length === 1, 'these');
  assert.equal(it.lost.length, 2);
  it.helper.say({ event: 'cancelled', id: 2 });
  await until(() => commandsOf(it.helper).filter((c) => c === 'end').length === 2, 'nothing is left of that one too');
});

test('over SSH: a press that comes too late freezes nothing', async (t) => {
  const it = withOverlay(t);
  it.eyes.isLate = true;
  await assert.rejects(it.far.live(frozenOnly().o).freeze(), /pressed too long ago/);
  assert.deepEqual(it.helper.heard(), []);
});

test('over SSH: freezing, a late press and a new start (R13, R14)', async (t) => {
  const it = withOverlay(t, { freeze: [{ event: 'frozen', id: 2 }] });
  const pictures = { ...MOMENTS, event: 'done', id: 2 };
  const one = frozenOnly({ chat: 'one' });
  const live = it.far.live(one.o);
  // Nothing has to be chosen for it.
  await live.freeze();
  // The picture waits on the Mac, and only the user's Send takes it away from there.
  assert.ok(!it.wire.join().includes(MOMENTS.picture.data));
  it.helper.say(pictures);
  await until(() => one.got.length === 1, 'they are sent');
  assert.deepEqual(one.got, [MOMENTS]);
  assert.ok(it.wire.join().includes(MOMENTS.picture.data));
  // Antiphon starts again while a picture waits: it stays until the user is done with it.
  const next = it.start();
  next.hello();
  await until(() => it.begun === 2, 'hello');
  assert.ok(!commandsOf(it.helper).includes('cancel') && !commandsOf(it.helper).includes('end'), commandsOf(it.helper).join());
  it.helper.say(pictures);
  await until(() => it.lost.length === 1, 'nobody is there for it, so it can be copied');
  it.helper.say({ event: 'cancelled', id: 2 });
  await until(() => commandsOf(it.helper).includes('end'), 'nothing is left');
  // The window of the Mac closes while a picture waits for an Antiphon that was started again.
  const two = frozenOnly({ chat: 'two' });
  await next.live(two.o).freeze();
  // Once the problem has arrived, the draft has too.
  it.helper.say({ event: 'draft', id: 2, unsent: '#1 waits' }, { event: 'error', id: 2, code: 'no_picture' });
  await until(() => two.got.length === 1, 'a problem');
  it.start().hello();
  await until(() => it.begun === 3, 'hello');
  assert.equal(it.lost.length, 1);
  it.eyes.dispose(true);
  assert.deepEqual(it.lost.slice(1), ['#1 waits']);
});

test('over SSH: if pointing can’t begin, the user hears of it', async () => {
  const { far } = twoComputers();
  const { got, o } = pointing();
  far.live(o);
  await until(() => got.length === 1, 'the problem');
  assert.deepEqual(got, [['failed', undefined]]);
});

const pointing = (more: Partial<LiveOptions> = {}) => {
  const got: unknown[] = [];
  const o: LiveOptions = { target: target(1), chat: 'a', texts: {}, ready: () => void got.push('ready'), said: (c) => void got.push(c), failed: (p) => void got.push([p.why, p.unsent]), ...more };
  return { got, o };
};
/** One that only freezes the screen. */
const frozenOnly = (more: Partial<LiveOptions> = {}) => pointing({ target: undefined, ...more });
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

test('over SSH: a comment that the user is writing while Antiphon stops can be copied', async (t) => {
  const it = withOverlay(t);
  await it.far.choose();
  const writing = async (far: FarScreen, text: string) => {
    const { got, o } = pointing();
    const live = far.live(o);
    await until(() => got.length === 1, 'it is ready');
    // Once the second one has arrived, the first one has too.
    it.helper.say({ event: 'draft', id: 1, unsent: text }, { event: 'error', id: 1, code: 'no_picture' });
    await until(() => got.length === 2, 'a problem');
    return live;
  };
  // The chat goes away.
  (await writing(it.far, '#1 the header')).end(true);
  await until(() => it.lost.length === 1, 'the first one');
  // Antiphon starts again.
  await writing(it.far, '#1 the footer');
  it.start().hello();
  await until(() => it.lost.length === 2, 'the second one');
  assert.deepEqual(it.lost, ['#1 the header', '#1 the footer']);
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
  await assert.rejects(slow.live(frozenOnly().o).freeze(), /not running on your Mac yet\. Reload the window/);
  // Freezing offers it too, and goes on after it.
  const helper = screenHelper(t);
  Object.assign(app.host, { root: helper.root });
  it.isInstalled = false;
  const { got, o } = frozenOnly();
  const live = it.start().live(o);
  await live.freeze();
  assert.deepEqual([got, helper.heard()], [[], []], 'they did not want it');
  app.answers.push(press('Install'));
  setTimeout(() => (it.isInstalled = true), 100);
  await live.freeze();
  await until(() => got.length === 1, 'the comments');
  assert.equal(it.installs, 3);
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
  // What is shared is frozen by the helper that points at it.
  helper.answer({
    freeze: [
      { event: 'frozen', id: 2 },
      { ...DONE, id: 2 },
    ],
  });
  page.say({ type: 'commentOnScreen' });
  await until(() => page.of('user').some((e) => e.text === commentsText(COMMENTS)), 'the comments');
  await until(() => page.of('assistantEnd').length === 2, 'the answer to them');
  assert.match(infosOf(page.got), /🖥 Picture sent: Chrome: Dashboard, with 3 comments and 2 close-ups/);
  page.say({ type: 'screenshot' });
  await until(() => JSON.stringify(last(page, 'attachments') ?? '').includes('Screenshot'), 'the screenshot');
  chat.opened!.stopSharing();
  await until(() => mac.did.at(-1) === 'share 1: over', 'the Mac hears it');
  assert.equal(w.shown.sharing, undefined);
  await until(() => commandsOf(helper).includes('end'), 'nothing stays on the screen');
  assert.deepEqual(commandsOf(helper), ['live', 'chat', 'freeze', 'cancel', 'end']);
});

test('over SSH: what can’t work there says so', async (t) => {
  const { w } = farWindow(t);
  // The keys belong to the Mac, and this helper would be on the other computer.
  w.settings.commentShortcut = 'ctrl+cmd+c';
  w.window.settingsChanged((name) => name === 'antiphon.commentShortcut');
  await new Promise((r) => setTimeout(r, 100));
  w.window.commands.microphone();
  await until(() => w.app.shown().some((s) => /your microphone is on yours\. Write to your agent instead/.test(s)), 'no microphone');
  const hub = w.hubView();
  assert.deepEqual(await hub.ask('remote.read'), { screenshots: false, noScreenshots: true });
  await assert.rejects(hub.ask('remote.allowScreenshots', { on: true }), /on another computer/);
  w.app.host.app.has.phone = false;
  await assert.rejects(hub.ask('phone.turn', { on: true }), /can use the chats of your Mac, but not yet those on another computer/);
  fs.writeFileSync(path.join(w.project, 'a.html'), '<p>');
  await assert.rejects(openInBrowser('a.html', w.project), /your browser can’t open it from there/);
  await assert.rejects(clips(() => ({ voice: '', speechRate: 1, whisperModel: '', language: '' })).speak('Hi'), /work only if Antiphon runs on a Mac/);
});

test('over SSH: the keys work in every app, and the comments go to the window that was used last', async (t) => {
  // A window of the Mac, with a chat.
  const w = startWindow(t);
  const helper = screenHelper(t);
  Object.assign(w.app.host, { root: helper.root });
  w.window.commands.newChat();
  const page = w.pages.at(-1)!.look();
  const nearComments = () => page.of('user').filter((e) => e.text === commentsText(COMMENTS)).length;
  // Not from the start, because on a Mac the window would take the real helper.
  w.settings.commentShortcut = 'ctrl+cmd+c';
  w.window.settingsChanged((name) => name === 'antiphon.commentShortcut');
  await until(() => commandsOf(helper).includes('shortcut'), 'the window has the keys');
  // And one that is connected to another computer.
  const at = { used: 5, comments: 0 };
  const keys = new FarKeys({ app: 'VS Code', keys: () => 'ctrl+cmd+c', usedAt: () => at.used, comment: async () => void at.comments++, problem: assert.fail, debug() {}, command: helper.command });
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
  const keys = new FarKeys({ app: 'VS Code', keys: () => 'ctrl+cmd+c', usedAt: () => at.used, comment: async () => void at.comments++, problem: assert.fail, debug() {}, command: helper.command });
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
  // A far window whose Antiphon is gone lets the one before it have the press.
  const broken = new FarKeys({ app: 'VS Code', keys: () => '', usedAt: () => 99, comment: () => Promise.reject(new Error('it is gone')), problem: assert.fail, debug() {} });
  t.after(() => broken.dispose());
  helper.say({ event: 'shortcut' });
  await until(() => page.of('user').length === 2, 'the near window again');
  // The others don't take it for a window with chats.
  const live = path.join(process.env.HOME!, '.antiphon/live');
  assert.equal(fs.readdirSync(live).filter((f) => f.endsWith('.json')).length, 1);
});

test('over SSH: several pictures arrive whole, and if nobody takes them or VS Code closes, their texts can be copied', async (t) => {
  const done = { ...MOMENTS, event: 'done', id: 1 };
  const it = withOverlay(t, {
    freeze: [
      { event: 'frozen', id: 2 },
      { ...done, id: 2 },
      { event: 'cancelled', id: 2 },
    ],
    live: [{ event: 'live', id: 1 }],
  });
  const frozen = frozenOnly();
  await it.far.live(frozen.o).freeze();
  await until(() => frozen.got.length === 1, 'those of the frozen screen');
  assert.deepEqual(frozen.got, [MOMENTS]);
  await it.far.choose();
  const { got, o } = pointing();
  it.far.live(o);
  await until(() => got.length === 1, 'it is ready');
  it.helper.say(done);
  await until(() => got.length === 2, 'the pictures');
  assert.deepEqual(got[1], MOMENTS);
  const texts = '#1 one\n#2 two\n#3 three';
  it.hangs = true;
  it.helper.say(done);
  await until(() => it.lost.length === 1, 'no answer');
  // What still waits in the helper when the extension on the Mac ends.
  it.hangs = false;
  it.helper.say({ event: 'draft', id: 1, unsent: texts }, done);
  await until(() => got.length === 3, 'the draft has arrived');
  it.helper.say({ event: 'draft', id: 1, unsent: texts }, { event: 'error', id: 1, code: 'no_picture' });
  await until(() => got.length === 4, 'a problem');
  it.eyes.dispose();
  assert.deepEqual(it.lost, [texts, texts]);
});

test('over SSH: when VS Code closes, Antiphon Screen waits until what wasn’t sent is kept', async (t) => {
  // What VS Code has beyond the stand-in, for as long as this test runs.
  const before = [stub.env, stub.window, stub.commands, stub.workspace].map((of) => [of, { ...of }] as const);
  const asked = new Map<string, (question: unknown) => Promise<unknown>>();
  const told: string[] = [];
  const disposable = () => ({ dispose() {} });
  Object.assign(stub.env, { remoteName: 'ssh-remote', appName: 'VS Code' });
  Object.assign(stub.window, {
    state: { focused: true },
    onDidChangeWindowState: disposable,
    createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    showWarningMessage: async (message: string) => void told.push(message),
  });
  Object.assign(stub.commands, { registerCommand: (name: string, run: never) => (asked.set(name, run), disposable()) });
  Object.assign(stub.workspace, { onDidChangeConfiguration: disposable });
  t.mock.method(nearScreen, 'choose', async () => target(1));
  t.mock.method(nearScreen, 'live', () => ({ name() {}, end: () => '#1 one\n#2 two' }));
  const kept = new Map<string, unknown>();
  let finish = () => {};
  const writing = new Promise<void>((resolve) => (finish = resolve));
  const context = {
    secrets: {},
    subscriptions: [] as { dispose(): void }[],
    workspaceState: { get: (key: string) => kept.get(key), update: (key: string, value: unknown) => writing.then(() => void kept.set(key, value)) },
  };
  t.after(() => {
    for (const s of context.subscriptions) s.dispose();
    for (const [of, was] of before) {
      for (const key of Object.keys(of)) if (!(key in was)) delete (of as Record<string, unknown>)[key];
      Object.assign(of, was);
    }
    setHost(testHost);
  });

  antiphonScreen.activate(context as never);
  const ask = asked.get(ASK)!;
  const question = { version: FAR_VERSION, run: 'r' };
  await ask({ ...question, what: 'choose', with: {} });
  await ask({ ...question, what: 'live', with: { live: 1, chat: 'x' } });
  // Antiphon starts again, and what only froze the screen stays until the window closes.
  await ask({ ...question, run: 's', what: 'hello', with: {} });
  assert.equal(kept.size, 0);
  let isClosed = false;
  const closing = Promise.resolve(antiphonScreen.deactivate()).then(() => (isClosed = true));
  for (let i = 0; i < 100; i++) await new Promise(setImmediate);
  assert.equal(isClosed, false, 'VS Code is to wait');
  finish();
  await closing;
  assert.deepEqual([...kept.values()], [['#1 one\n#2 two']]);
  assert.deepEqual(told, [], 'it is offered the next time');
});
