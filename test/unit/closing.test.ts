import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ListedRun } from '../../src/runs/api';
import { closeNotices, postCloseNotices, runningHere, runningStatus } from '../../src/runs/closing';
import type { Messenger, MessengerId } from '../../src/messengers/api';
import type { AskPlace } from '../../src/workflows/api';
import { ASK_PLACES, ASK_PROJECT, placeFor } from '../../src/workflows/askPlaces';
import { keepAsked, MAIN_ASKED, shouldAskMain } from '../../src/workflows/mainChat';
import { messengersHandlers } from '../../src/messengers/handlers';
import type { HubContext } from '../../src/hub/context';

const run = (more: Partial<ListedRun>): ListedRun => ({
  id: '1a2b3c4d-0000', workflow: '/fix-bug', title: 'Fix the login', request: 'Fix the login', state: 'working', agent: 'claude', folder: '/work/antiphon', thisProject: true, at: 1,
  steps: [], agents: [], started: 1, updated: 1, live: 'here', ...more,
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
  assert.deepEqual(runningHere(runs).map((r) => r.id), ['a', 'b', 'c']);
});

test('closing: the status bar shows how many run, and how many wait for you', () => {
  assert.equal(runningStatus([]), undefined);
  assert.equal(runningStatus([run({ state: 'done', live: undefined }), run({ live: 'elsewhere' })]), undefined);
  const one = runningStatus([run({})]);
  assert.equal(one?.text, '$(sync~spin) 1 workflow running');
  assert.match(one!.tooltip, /\[antiphon · \/fix-bug: Fix the login · 1a2b3c4d\] is working/);
  assert.match(one!.tooltip, /Closing or reloading this window suspends them/);
  const two = runningStatus([run({}), run({ id: 'ffff0000', workflow: '/review', title: 'Review', state: 'waiting' })]);
  assert.equal(two?.text, '$(bell) 2 workflows running, 1 waits for you');
  assert.match(two!.tooltip, /\/review: Review · ffff0000\] waits for you/);
  const many = runningStatus(Array.from({ length: 12 }, (_, i) => run({ id: `r${i}` })));
  assert.match(many!.tooltip, /and 2 more/);
});

test('closing: with no chat app set up for the project or the workflow, nothing is posted', () => {
  const m = memory();
  assert.deepEqual(closeNotices([run({})], (w) => placeFor(m, w)), []);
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
  assert.deepEqual(notices.map((n) => n.place.on), ['slack', 'discord', 'telegram']);
  const [slack, discord, telegram] = notices.map((n) => n.text);
  assert.match(slack, /^VS Code closed or reloaded the window, so these runs are suspended:\n• \[antiphon · \/fix-bug: Fix the login · aaaa0001\]\n• \[antiphon · \/spec: Export · aaaa0002\], which waited for your answer\n\nAnswers here no longer reach them\. Open the project in VS Code again and press Resume on the Runs page to go on\.$/);
  assert.match(discord, /this run is suspended:\n• \[antiphon · \/review: Review it · bbbb0001\], which was in line\n\nOpen the project/);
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

test('main chat: asked only with two or more chat apps and no channel for the project', () => {
  assert.equal(shouldAskMain(memory(), []), false);
  assert.equal(shouldAskMain(memory(), ['telegram']), false);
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

test('main chat: connecting a chat app lets the project be asked, after the page is told', async () => {
  const order: string[] = [];
  const account = { signIn: async () => void order.push('signIn') } as unknown as HubContext['messengers']['slack'];
  const ctx = { messengers: { slack: account, discord: account, telegram: account }, changed: (t: string) => order.push(`changed ${t}`), messengerConnected: () => order.push('connected') } as unknown as HubContext;
  await messengersHandlers(ctx)['messengers.connect']({ on: 'discord', token: 't' });
  assert.deepEqual(order, ['signIn', 'changed inbox', 'connected']);
  // Without the hook, as in other hosts of the page, connecting still works.
  const plain = { ...ctx, messengerConnected: undefined } as unknown as HubContext;
  await messengersHandlers(plain)['messengers.connect']({ on: 'slack', token: 't' });
});
