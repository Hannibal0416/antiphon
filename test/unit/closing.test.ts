import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ListedRun } from '@antiphon/shared/runs/api';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CloseNotifier, closeNotices, postCloseNotices, READY_MS, runningHere, runningStatus, shutDown } from '@antiphon/core/runs/closing';
import { RemotePlace } from '@antiphon/core/remote/place';
import { chooseMainChat, offerMainChat } from '@antiphon/core/workflows/chooseMain';
import type { Messenger, MessengerId } from '@antiphon/shared/messengers/api';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import { ASK_PLACES, ASK_PROJECT, placeFor } from '@antiphon/core/workflows/askPlaces';
import { keepAsked, MAIN_ASKED, needsMainFor, shouldAskMain } from '@antiphon/core/workflows/mainChat';
import { messengersHandlers } from '@antiphon/core/messengers/handlers';
import type { HubContext } from '@antiphon/core/hub/context';

const run = (more: Partial<ListedRun>): ListedRun => ({
  id: '1a2b3c4d-0000',
  workflow: '/fix-bug',
  title: 'Fix the login',
  request: 'Fix the login',
  state: 'working',
  agent: 'claude',
  folder: '/work/antiphon',
  thisProject: true,
  at: 1,
  steps: [],
  agents: [],
  started: 1,
  updated: 1,
  live: 'here',
  ...more,
});

const PLACES: Record<MessengerId, AskPlace> = {
  slack: { on: 'slack', channel: 'C0123ABC', name: 'antiphon', person: 'U0123ABC', personName: 'Han' },
  discord: { on: 'discord', channel: '123456789012345678', name: 'antiphon', person: '223456789012345678', personName: 'Han' },
  telegram: { on: 'telegram', channel: '12345', name: 'Han', person: '12345', personName: 'Han' },
};

/** Remembers like the workspace state of VS Code. */
const memory = (start: Record<string, unknown> = {}) => {
  const kept = { ...start };
  return { kept, recall: <T>(key: string) => kept[key] as T | undefined, remember: (key: string, value: unknown) => void (value === undefined ? delete kept[key] : (kept[key] = value)) };
};

const fakeMessenger = (posted: { on: MessengerId; channel: string; text: string }[], on: MessengerId, delay = 0) =>
  ({
    post: async (channel: string, text: string) => {
      await new Promise((resolve) => setTimeout(resolve, delay));
      posted.push({ on, channel, text });
      return 'm1';
    },
  }) as unknown as Messenger;

test('closing: only runs that work, wait or are in line in this window count', () => {
  const runs = [
    run({ id: 'a', state: 'working' }),
    run({ id: 'b', state: 'waiting' }),
    run({ id: 'c', state: 'queued' }),
    run({ id: 'd', state: 'working', live: 'elsewhere' }),
    run({ id: 'e', state: 'done', live: undefined }),
    run({ id: 'f', state: 'suspended', live: undefined }),
  ];
  assert.deepEqual(
    runningHere(runs).map((r) => r.id),
    ['a', 'b', 'c'],
  );
});

test('closing: the status bar shows how many run, and how many wait for you', () => {
  assert.equal(runningStatus([]), undefined);
  assert.equal(runningStatus([run({ state: 'done', live: undefined }), run({ live: 'elsewhere' })]), undefined);
  const one = runningStatus([run({})]);
  assert.deepEqual([one?.icon, one?.text], ['sync~spin', '1 workflow running']);
  assert.match(one!.tooltip, /\[antiphon · \/fix-bug: Fix the login · 1a2b3c4d\] is working/);
  assert.match(one!.tooltip, /Closing or reloading this window suspends them/);
  const two = runningStatus([run({}), run({ id: 'ffff0000', workflow: '/review', title: 'Review', state: 'waiting' })]);
  assert.deepEqual([two?.icon, two?.text], ['bell', '2 workflows running, 1 waits for you']);
  // Runs in line haven't begun, so they aren't called running.
  assert.equal(runningStatus([run({}), run({ id: 'q1', state: 'queued' }), run({ id: 'q2', state: 'queued' })])?.text, '1 workflow running, 2 in line');
  const lined = runningStatus([run({ state: 'queued' })]);
  assert.deepEqual([lined?.icon, lined?.text], ['clock', '1 workflow in line']);
  assert.match(lined!.tooltip, /is in line/);
  assert.match(two!.tooltip, /\/review: Review · ffff0000\] waits for you/);
  const many = runningStatus(Array.from({ length: 12 }, (_, i) => run({ id: `r${i}` })));
  assert.match(many!.tooltip, /and 2 more/);
});

test('closing: with no chat app set up for the project or the workflow, nothing is posted', () => {
  const m = memory();
  assert.deepEqual(
    closeNotices([run({})], (w) => placeFor(m, w)),
    [],
  );
});

test('closing: one message for each chat, with the runs that ask there, in Slack, Discord and Telegram', () => {
  // The project asks in Slack; /review asks in Discord, /quiet only in VS Code, /phone in Telegram.
  const m = memory({ [ASK_PROJECT]: PLACES.slack, [ASK_PLACES]: { review: PLACES.discord, quiet: 'off', phone: PLACES.telegram } });
  const notices = closeNotices(
    [
      run({ id: 'aaaa0001', state: 'working' }),
      run({ id: 'aaaa0002', workflow: '/spec', title: 'Export', state: 'waiting' }),
      run({ id: 'bbbb0001', workflow: '/review', title: 'Review it', state: 'queued' }),
      run({ id: 'cccc0001', workflow: '/quiet', title: 'Silent' }),
      run({ id: 'dddd0001', workflow: '/phone', title: 'Call' }),
      run({ id: 'eeee0001', state: 'done', live: undefined }),
    ],
    (w) => placeFor(m, w),
  );
  assert.deepEqual(
    notices.map((n) => n.place.on),
    ['slack', 'discord', 'telegram'],
  );
  const [slack, discord, telegram] = notices.map((n) => n.text);
  assert.match(
    slack,
    /^Antiphon stopped in the VS Code window of antiphon, as it was closed or reloaded\. These runs are suspended:\n• \[antiphon · \/fix-bug: Fix the login · aaaa0001\]\n• \[antiphon · \/spec: Export · aaaa0002\], which waited for your answer\n\nAnswers here no longer reach them\. Open the project in VS Code again and press Resume on the Runs page to go on\.$/,
  );
  assert.match(discord, /This run is suspended:\n• \[antiphon · \/review: Review it · bbbb0001\], which was in line\n\nOpen the project/);
  assert.match(telegram, /\/phone: Call · dddd0001/);
  assert.doesNotMatch(notices.map((n) => n.text).join('\n'), /Silent|eeee0001/);
});

test('closing: all chats get their message at once, and a slow or broken one never holds up the close', async () => {
  const posted: { on: MessengerId; channel: string; text: string }[] = [];
  const notices = [
    { place: PLACES.slack, text: 'one' },
    { place: PLACES.discord, text: 'two' },
    { place: PLACES.telegram, text: 'three' },
  ];
  const apis: Record<MessengerId, Messenger> = { slack: fakeMessenger(posted, 'slack', 10), discord: fakeMessenger(posted, 'discord', 1_500), telegram: fakeMessenger(posted, 'telegram', 10) };
  const started = Date.now();
  const count = await postCloseNotices(notices, async (on) => (on === 'telegram' ? Promise.reject(new Error('no token')) : apis[on]), 200);
  assert.ok(Date.now() - started < 1_000, 'it gave up in time');
  assert.equal(count, 1);
  assert.deepEqual(posted, [{ on: 'slack', channel: 'C0123ABC', text: 'one' }]);
  assert.equal(await postCloseNotices([], async () => apis.slack), 0);
});

test('main chat: asked only with a chat app and no channel for the project', () => {
  assert.equal(shouldAskMain(memory(), []), false);
  assert.equal(shouldAskMain(memory(), ['telegram']), true);
  assert.equal(shouldAskMain(memory(), ['slack', 'telegram']), true);
  assert.equal(shouldAskMain(memory(), ['slack', 'discord', 'telegram']), true);
  assert.equal(shouldAskMain(memory({ [ASK_PROJECT]: PLACES.discord }), ['slack', 'telegram']), false);
  // A broken channel is none.
  assert.equal(shouldAskMain(memory({ [ASK_PROJECT]: { ...PLACES.slack, channel: 'x' } }), ['slack', 'telegram']), true);
});

test('main chat: asked once, and again only when another chat app is connected since', () => {
  const m = memory();
  keepAsked(m, ['telegram', 'slack']);
  assert.deepEqual(m.kept[MAIN_ASKED], ['slack', 'telegram']);
  assert.equal(shouldAskMain(m, ['slack', 'telegram']), false);
  assert.equal(shouldAskMain(m, ['telegram', 'slack']), false);
  // One was disconnected: nothing new to choose from.
  assert.equal(shouldAskMain(m, ['slack']), false);
  assert.equal(shouldAskMain(m, ['slack', 'discord', 'telegram']), true);
  assert.equal(shouldAskMain(memory({ [MAIN_ASKED]: 'broken' }), ['slack', 'telegram']), true);
});

test('main chat: the chosen one is where questions and notices of every workflow go, unless a workflow chose its own', () => {
  const m = memory({ [ASK_PROJECT]: PLACES.telegram, [ASK_PLACES]: { review: PLACES.slack, quiet: 'off' } });
  assert.equal(placeFor(m, '/fix-bug')?.on, 'telegram');
  assert.equal(placeFor(m, 'fix-bug')?.on, 'telegram');
  assert.equal(placeFor(m, '/review')?.on, 'slack');
  assert.equal(placeFor(m, '/quiet'), undefined);
});

test('main chat: connecting a chat app asks nothing about the project, and only tells the page', async () => {
  const order: string[] = [];
  const account = { signIn: async () => void order.push('signIn') } as unknown as HubContext['messengers']['slack'];
  const ctx = { messengers: { slack: account, discord: account, telegram: account }, changed: (t: string) => order.push(`changed ${t}`) } as unknown as HubContext;
  await messengersHandlers(ctx)['messengers.connect']({ on: 'discord', token: 't' });
  assert.deepEqual(order, ['signIn', 'changed inbox']);
});

test('closing: the chat apps are read while runs go on, so the close only posts', async () => {
  let clock = 0;
  const reads: MessengerId[] = [];
  const posted: { on: MessengerId; channel: string; text: string }[] = [];
  let runs = [run({ id: 'aaaa0001' })];
  const m = memory({ [ASK_PROJECT]: PLACES.telegram, [ASK_PLACES]: { review: PLACES.slack, quiet: 'off' } });
  const broken = new Set<MessengerId>();
  const notifier = new CloseNotifier({
    runs: () => runs,
    placeFor: (w) => placeFor(m, w),
    messenger: async (on) => {
      reads.push(on);
      if (broken.has(on)) throw new Error('not connected');
      return fakeMessenger(posted, on);
    },
    now: () => clock,
  });
  // Nothing was read before: nothing is posted, rather than reading the secret storage while VS Code closes.
  assert.equal(await notifier.notify(200), 0);
  assert.deepEqual(reads, []);
  await notifier.prepare();
  assert.deepEqual(reads, ['telegram']);
  await notifier.prepare();
  assert.deepEqual(reads, ['telegram'], 'read once, not on every change of the runs');
  // A run of a workflow that asks in Slack, and one that asks only in VS Code.
  runs = [...runs, run({ id: 'bbbb0001', workflow: '/review' }), run({ id: 'cccc0001', workflow: '/quiet' })];
  broken.add('slack');
  await notifier.prepare();
  assert.deepEqual(reads, ['telegram', 'slack']);
  assert.equal(await notifier.notify(200), 1);
  assert.deepEqual(
    posted.map((p) => p.on),
    ['telegram'],
  );
  // After a while they are read again, as the user may have connected another account.
  clock += READY_MS;
  broken.delete('slack');
  await notifier.prepare();
  assert.deepEqual(reads.slice(2).sort(), ['slack', 'telegram']);
  posted.length = 0;
  assert.equal(await notifier.notify(200), 2);
  assert.deepEqual(posted.map((p) => p.on).sort(), ['slack', 'telegram']);
});

test('closing: on deactivate the runs are read before the chats stop them, and a failure stops nothing else', async () => {
  const order: string[] = [];
  await shutDown(
    () => {
      order.push('read the runs');
      return new Promise((resolve) => setTimeout(() => resolve(order.push('posted')), 20));
    },
    () => order.push('stop the chats'),
  );
  assert.deepEqual(order, ['read the runs', 'stop the chats', 'posted']);
  // A notice that throws, or rejects, still lets the chats stop.
  const stopped: string[] = [];
  await shutDown(
    () => {
      throw new Error('broken');
    },
    () => stopped.push('a'),
  );
  await shutDown(
    () => Promise.reject(new Error('offline')),
    () => stopped.push('b'),
  );
  await shutDown(undefined, () => stopped.push('c'));
  assert.deepEqual(stopped, ['a', 'b', 'c']);
  // A chat that fails to stop still waits for the posts, and the failure is not hidden.
  let posted = false;
  await assert.rejects(
    shutDown(
      () => new Promise((resolve) => setTimeout(() => resolve((posted = true)), 10)),
      () => {
        throw new Error('dispose failed');
      },
    ),
    /dispose failed/,
  );
  assert.equal(posted, true);
});

test('main chat: asked when a run would ask in the main chat app, not for a workflow with its own choice', () => {
  const m = memory({ [ASK_PLACES]: { review: PLACES.slack, quiet: 'off' } });
  assert.equal(needsMainFor(m, '/fix-bug'), true);
  assert.equal(needsMainFor(m, '/review'), false);
  assert.equal(needsMainFor(m, '/quiet'), false);
  assert.equal(needsMainFor(memory({ [ASK_PROJECT]: PLACES.discord }), '/fix-bug'), false);
});

/** Answers the questions of VS Code in order: each answer gets what was shown. */
function scriptUI(answers: ((shown: { message?: string; items?: { label: string }[]; buttons?: string[] }) => unknown)[]) {
  const shown: string[] = [];
  const next = (s: { message?: string; items?: { label: string }[]; buttons?: string[] }) => {
    const answer = answers.shift();
    return Promise.resolve(answer ? answer(s) : undefined);
  };
  Object.assign(vscode.window, {
    showInformationMessage: (message: string, ...rest: unknown[]) => {
      const buttons = rest.filter((r): r is string => typeof r === 'string');
      shown.push(`info: ${message}${buttons.length ? ` [${buttons.join(' | ')}]` : ''}`);
      return buttons.length ? next({ message, buttons }) : Promise.resolve(undefined);
    },
    showErrorMessage: (message: string) => {
      shown.push(`error: ${message}`);
      return Promise.resolve(undefined);
    },
    showQuickPick: (items: { label: string }[], o: { title?: string }) => {
      shown.push(`pick: ${o.title}: ${items.map((i) => i.label).join(', ')}`);
      return next({ items });
    },
  });
  return { shown, left: answers };
}

const press = (label: string) => (s: { items?: { label: string }[]; buttons?: string[] }) => s.items?.find((i) => i.label === label) ?? s.buttons?.find((b) => b === label);

/** Messengers as the extension has them: connected or not, with one chat and one person each. */
function messengersOf(connected: MessengerId[]) {
  const of = (on: MessengerId) => ({
    account: async () => (connected.includes(on) ? { team: 'x' } : undefined),
    api: async () =>
      ({
        channels: async () => [{ id: PLACES[on].channel, name: PLACES[on].name }],
        members: async () => [{ id: PLACES[on].person, name: PLACES[on].personName }],
      }) as unknown as Messenger,
  });
  return { slack: of('slack'), discord: of('discord'), telegram: of('telegram') };
}

const remoteIn = () => new RemotePlace(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'remote-')), 'remote.json'));

test('main chat: the offer sets the project channel, and offers the remote chat with what it changes', async () => {
  const m = memory();
  const remote = remoteIn();
  const ui = scriptUI([press('Telegram'), press('Han'), press('No')]);
  assert.equal(await offerMainChat(m, messengersOf(['slack', 'telegram']), remote), true);
  assert.deepEqual(ui.left, []);
  assert.deepEqual(m.kept[ASK_PROJECT], PLACES.telegram);
  assert.deepEqual(m.kept[MAIN_ASKED], ['slack', 'telegram']);
  assert.match(ui.shown[0], /^info: Slack and Telegram are connected\. Which one should Antiphon use to talk to you about this project\? \[Slack \| Telegram \| Not now\]$/);
  assert.match(ui.shown.join('\n'), /Also talk to your open chats from there, from your phone\? \[No \| Use it\]/);
  assert.equal(remote.read(), undefined, 'No keeps the remote chat off');
  // Asked once only.
  const again = scriptUI([]);
  assert.equal(await offerMainChat(m, messengersOf(['slack', 'telegram']), remote), false);
  assert.deepEqual(again.shown, []);
});

test('main chat: Not now, or closing the question, counts as an answer, and two runs at once ask once', async () => {
  const m = memory();
  const ui = scriptUI([press('Not now')]);
  const [a, b] = await Promise.all([offerMainChat(m, messengersOf(['slack', 'discord']), remoteIn()), offerMainChat(m, messengersOf(['slack', 'discord']), remoteIn())]);
  assert.deepEqual([a, b], [false, false]);
  assert.equal(ui.shown.length, 1);
  assert.equal(m.kept[ASK_PROJECT], undefined);
  assert.deepEqual(m.kept[MAIN_ASKED], ['discord', 'slack']);
  const closed = memory();
  scriptUI([() => undefined]);
  assert.equal(await offerMainChat(closed, messengersOf(['slack', 'discord']), remoteIn()), false);
  assert.deepEqual(closed.kept[MAIN_ASKED], ['discord', 'slack']);
  // Without a chat app there is nothing to ask.
  const none = scriptUI([]);
  assert.equal(await offerMainChat(memory(), messengersOf([]), remoteIn()), false);
  assert.deepEqual(none.shown, []);
});

test('main chat: with one chat app, it asks once whether to use it', async () => {
  const m = memory();
  const ui = scriptUI([press('Choose Chat…'), press('Han'), press('No')]);
  assert.equal(await offerMainChat(m, messengersOf(['telegram']), remoteIn()), true);
  assert.deepEqual(m.kept[ASK_PROJECT], PLACES.telegram);
  assert.match(ui.shown[0], /^info: Telegram is connected\. Should Antiphon use it to talk to you about this project\? \[Choose Chat… \| Not now\]$/);
  const no = memory();
  scriptUI([press('Not now')]);
  assert.equal(await offerMainChat(no, messengersOf(['telegram']), remoteIn()), false);
  const again = scriptUI([]);
  assert.equal(await offerMainChat(no, messengersOf(['telegram']), remoteIn()), false);
  assert.deepEqual([no.kept[ASK_PROJECT], again.shown], [undefined, []]);
});

test('main chat: Use it makes it the remote chat too, but a remote chat that is chosen is never replaced', async () => {
  const remote = remoteIn();
  // Slack's fake chat has one person, so only the chat is picked.
  const ui = scriptUI([press('Slack'), press('antiphon'), press('Use it')]);
  assert.equal(await offerMainChat(memory(), messengersOf(['slack', 'telegram']), remote), true);
  assert.deepEqual(remote.read(), PLACES.slack);
  assert.match(ui.shown.join('\n'), /The remote chat is Slack, antiphon too/);
  // Another project picks Telegram: the remote chat stays Slack.
  const m = memory();
  const later = scriptUI([press('Telegram'), press('Han')]);
  assert.equal(await offerMainChat(m, messengersOf(['slack', 'telegram']), remote), true);
  assert.deepEqual(m.kept[ASK_PROJECT], PLACES.telegram);
  assert.deepEqual(remote.read(), PLACES.slack);
  assert.match(later.shown.join('\n'), /The remote chat stays Slack, antiphon, for all windows/);
  assert.doesNotMatch(later.shown.join('\n'), /Also talk to your open chats/);
});

test('main chat: the command changes it, or sets the project back to Only in VS Code', async () => {
  const m = memory({ [ASK_PROJECT]: PLACES.slack, [ASK_PLACES]: { review: PLACES.discord } });
  const remote = remoteIn();
  remote.write(PLACES.slack);
  const ui = scriptUI([press('Only in VS Code')]);
  assert.equal(await chooseMainChat(m, messengersOf(['slack', 'discord']), remote), true);
  assert.equal(m.kept[ASK_PROJECT], undefined);
  assert.match(ui.shown[0], /^pick: The main chat app of this project: Slack, Discord, Only in VS Code$/);
  // A workflow's own channel stays.
  assert.equal(placeFor(m, '/review')?.on, 'discord');
  assert.equal(placeFor(m, '/fix-bug'), undefined);
  // Without a channel, there is no Only in VS Code to choose, and closing the pick changes nothing.
  const none = scriptUI([() => undefined]);
  assert.equal(await chooseMainChat(m, messengersOf(['slack', 'discord']), remote), false);
  assert.match(none.shown[0], /: Slack, Discord$/);
  const choose = scriptUI([press('Discord'), press('antiphon')]);
  assert.equal(await chooseMainChat(m, messengersOf(['slack', 'discord']), remote), true);
  assert.deepEqual(m.kept[ASK_PROJECT], PLACES.discord);
  assert.match(choose.shown.join('\n'), /Discord, antiphon is the main chat app of this project now\. The remote chat stays Slack/);
  const nothing = scriptUI([]);
  assert.equal(await chooseMainChat(memory(), messengersOf([]), remote), false);
  assert.match(nothing.shown[0], /Connect Telegram, Slack or Discord on the Connectors page first/);
});

test('main chat: a chat app that fails while choosing changes nothing, and says why', async () => {
  const m = memory();
  const broken = { ...messengersOf(['slack', 'telegram']), telegram: { account: async () => ({ team: 'x' }), api: async () => Promise.reject(new Error('Telegram is not connected')) } };
  const ui = scriptUI([press('Telegram')]);
  assert.equal(await offerMainChat(m, broken as never, remoteIn()), false);
  assert.equal(m.kept[ASK_PROJECT], undefined);
  assert.match(ui.shown.join('\n'), /error: Could not choose the main chat app: Telegram is not connected/);
});
