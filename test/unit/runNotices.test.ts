import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Failure, Run } from '@antiphon/shared/runs/api';
import { RunNotices, type Notice } from '@antiphon/core/runs/runNotices';
import { matchModel } from '@antiphon/core/runs/models';
import type { AgentModel } from '@antiphon/shared/agents/common/abilities';
import { RunStore } from '@antiphon/core/runs/store';
import { MaybePosted } from '@antiphon/shared/messengers/api';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import type { Reply } from '@antiphon/shared/messengers/api';

/** A reply as the fake channel keeps it: where it was written, by whom, and its message id. */
interface Said extends Reply {
  channel: string;
  thread: string;
  person: string;
  ts: string;
}

const PROJECT = '/projects/app';
/** What Claude offers, as its model picker lists it. */
const MODELS: AgentModel[] = [
  { value: '', label: 'Default', description: '', efforts: [] },
  { value: 'opus', label: 'Opus 4.7', description: '', efforts: [] },
  { value: 'sonnet', label: 'Sonnet 4.6', description: '', efforts: [] },
];
const PLACE: AskPlace = { on: 'slack', channel: 'C1', name: 'builds', person: 'U1', personName: 'Kim' };
/** The Mac's clock. Fixed, so that the tests don't depend on today's date. */
const START = new Date(2026, 11, 25, 9, 0).getTime();
/** Sat 26 Dec at 14:00 on the Mac, as the texts show it. */
const RESET = new Date(2026, 11, 26, 14, 0).getTime();
const ENDING = 'Open Runs in VS Code to read more and to resume it.';
const WAIT = 'The token limit is reached (429). It waits, and goes on by itself on Sat 26 Dec at 14:00.';

/** Seconds after the start of the clock. */
const at = (sec: number) => START + sec * 1000;

interface Post {
  channel: string;
  text: string;
  to?: string;
  aloud?: string;
  thread?: string;
  ts: string;
}

/** A Mac with one store of runs, a clock the test moves, and a Slack that only remembers. Each window is one instance. */
function setup(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notices-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new RunStore(path.join(dir, 'runs'));
  const notices = path.join(dir, 'notices');
  const world = {
    now: START,
    place: PLACE as AskPlace | undefined,
    /** The runs that this window works on. */
    here: new Set<string>(),
    chats: new Set<string>(),
    /** Every post fails with this, as when the network is gone. */
    offline: undefined as Error | undefined,
    /** Posts wait until this is resolved. */
    gate: undefined as Promise<void> | undefined,
    /** The chat of the run is busy, as far as the test says. */
    busy: false,
    /** The notifications of VS Code that are shown and not answered yet. */
    /** Runs go on by themselves after a limit. Off, so that the other tests are about the question. */
    alone: false,
    alerts: [] as string[],
    /** When the limit of an agent resets, as its plan says, and who was asked for it. */
    reset: undefined as number | Error | undefined,
    resetAsked: [] as string[],
    askers: [] as { text: string; resolve: (yes: boolean | undefined) => void }[],
    resumed: [] as string[],
    /** The model of each resume, if another one was asked for. */
    models: [] as (string | undefined)[],
    /** The agent of each resume, if another one takes over. */
    agents: [] as (string | undefined)[],
    /** The other agents the user is signed in to. */
    others: ['codex'] as string[],
    resumeError: undefined as Error | undefined,
    /** Resumes wait until this is resolved. */
    resumeGate: undefined as Promise<void> | undefined,
    /** VS Code cannot show a question, as when its notifications are off. */
    askError: undefined as Error | undefined,
    /** The result of a run is told in the chat app in another way. */
    answered: false,
    heard: false,
    tellError: undefined as Error | undefined,
    tells: [] as string[],
    attempts: [] as string[],
    posts: [] as Post[],
    problems: [] as string[],
    /** The replies that people wrote in the channel. */
    replies: [] as Said[],
    /** Each look for a reply, as the channel and thread it was asked in. */
    looks: [] as { channel: string; thread: string }[],
    /** Every look fails with this, as when the network is gone. */
    replyError: undefined as Error | undefined,
    /** Looks wait until this is resolved, so that a change can happen while a reply is read. */
    lookGate: undefined as Promise<void> | undefined,
  };
  let counter = 0;
  /** A reply in the thread of the last post, from Kim unless another person is given. */
  function say(text: string, o: { person?: string; spoken?: boolean; problem?: string } = {}) {
    const last = world.posts.at(-1)!;
    world.replies.push({ channel: last.channel, thread: last.thread ?? last.ts, person: o.person ?? 'U1', text, spoken: o.spoken, problem: o.problem, ts: String(++counter) });
  }
  const windows: RunNotices[] = [];
  /** One window of this Mac. Two of them stand for two VS Code windows on one project. */
  function open(): RunNotices {
    const window = new RunNotices({
      dir: notices,
      runs: () => store.list(PROJECT, (id) => world.here.has(id)),
      isInChat: (id) => world.chats.has(id),
      chatBusy: () => world.busy,
      place: () => world.place,
      messenger: async () => ({
        post: async (channel, text, o = {}) => {
          await world.gate;
          world.attempts.push(text);
          if (world.offline) throw world.offline;
          const ts = String(++counter);
          world.posts.push({ channel, text, ...o, ts });
          return ts;
        },
        replyBy: async (person, channel, thread, after) => {
          world.looks.push({ channel, thread });
          await world.lookGate;
          if (world.replyError) throw world.replyError;
          return world.replies.find((r) => r.person === person && r.channel === channel && r.thread === thread && Number(r.ts) > Number(after));
        },
      }),
      ask: (text) => (world.askError ? Promise.reject(world.askError) : new Promise((resolve) => world.askers.push({ text, resolve }))),
      goesOnAlone: () => world.alone,
      resetOf: async (agent) => {
        world.resetAsked.push(agent);
        if (world.reset instanceof Error) throw world.reset;
        return world.reset;
      },
      alert: (text) => world.alerts.push(text),
      resume: async (id, model, agent) => {
        if (world.resumeError) throw world.resumeError;
        await world.resumeGate;
        world.resumed.push(id);
        world.models.push(model);
        world.agents.push(agent);
      },
      // As the extension does: a signed-in agent's name is another agent, which then takes over.
      otherAgents: () => world.others,
      model: async (_run, word) =>
        word === 'codex' ? { found: { value: '', label: 'Codex', agent: 'codex' as const }, known: [] } : { found: matchModel(MODELS, word), known: MODELS.filter((m) => m.value).map((m) => m.label) },
      tell: (text) => {
        if (world.tellError) throw world.tellError;
        world.tells.push(text);
      },
      answered: () => world.answered,
      heard: () => world.heard,
      problem: (text) => world.problems.push(text),
      now: () => world.now,
    });
    windows.push(window);
    return window;
  }
  t.after(() => windows.forEach((w) => w.dispose()));
  /** Lets the answers and the posts that follow them run. They only use promises, so one turn of the event loop is enough. */
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  /** Presses a button of the notification number n: true for Continue, false for Not now, undefined for closed. */
  async function press(n: number, yes: boolean | undefined) {
    world.askers[n].resolve(yes);
    await flush();
  }
  return { store, notices, world, open, press, flush, say };
}

/** A run as the store keeps it. The test sets what matters; the rest is plausible. */
function run(over: Partial<Run> = {}): Run {
  return {
    id: 'r1',
    workflow: '/build',
    steps: [],
    at: -1,
    state: 'failed',
    title: 'Add a login',
    request: 'Add a login',
    agent: 'claude',
    folder: PROJECT,
    background: 'copy',
    failure: { kind: 'other' },
    ended: START,
    agents: [],
    started: START - 600_000,
    updated: START,
    ...over,
  };
}

/** The first line of each message of run r1, which says whose it is. */
const LABEL = (id = 'r1', title = ': Add a login') => `[app · /build${title} · ${id}]`;
/** A limit says that another model can continue now. */
const WITH_ANOTHER =
  'To continue now with another Claude model, reply “continue with” and its name, such as “continue with sonnet”. Another agent can take over too, such as “continue with codex”, for this run only.';
const FAILED_TEXT = (reason: string, last = ENDING, id = 'r1') => `${LABEL(id)}\n\n${reason}\n\n${last}${/429/.test(reason) ? `\n\n${WITH_ANOTHER}` : ''}`;

const LIMIT: Failure = { kind: 'limit', resetsAt: RESET };
/** A minute after the reset, when the question is asked. */
const ASK = RESET + 60_000;
const DAY = 24 * 3600_000;
const ASKED = 'The token limit should have reset. Continue /build: Add a login?';
const QUESTION = 'The token limit should have reset by now. Do you want to continue /build: Add a login?\n\nReply in this thread with yes or no, or with “continue with” and another model.';
const DEALT = 'This no longer waits for you. It was answered or stopped in VS Code.';
const BUSY = 'The chat is busy. It goes on as soon as the chat is free.';
const NOT_CONTINUED = 'It could not be continued. Open Runs in VS Code.';
const NO_ANSWER = 'No answer, so it stays stopped. Resume it under Runs in VS Code.';
const CONTINUING = 'Continuing. It goes on in VS Code.';
const STAYS = 'OK, it stays stopped. You can resume it under Runs in VS Code.';

test('a failed run is posted a minute after it failed, not before', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run());
  const notices = open();
  world.now = at(59);
  await notices.tick();
  assert.equal(world.posts.length, 0, 'not within the minute');
  world.now = at(60);
  await notices.tick();
  assert.equal(world.posts.length, 1);
});

test('a background run that cannot start says it failed with an error, and never the error text', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ problem: "ENOENT: no such file or directory, open '/Users/kim/gone/app'" }));
  world.now = at(60);
  await open().tick();
  assert.equal(world.posts[0].text, FAILED_TEXT('It failed with an error.'));
});

test('a limit says when it resets, and that the user is asked then', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ failure: { kind: 'limit', resetsAt: RESET } }));
  world.now = at(60);
  await open().tick();
  assert.equal(world.posts[0].text, FAILED_TEXT('It failed: the token limit is reached (429).', 'It resets on Sat 26 Dec at 14:00. I will ask you then whether to continue.'));
});

test('a limit without a known reset time says to open Runs', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ failure: { kind: 'limit' } }));
  world.now = at(60);
  await open().tick();
  assert.equal(world.posts[0].text, FAILED_TEXT('It failed: the token limit is reached (429).'));
  assert.equal(world.askers.length, 0, 'VS Code is not asked, as there is no reset time to wait for');
});

test('a tick with nothing to do reads the store once, however many runs there are', async (t) => {
  const { store, world, open, press } = setup(t);
  for (let i = 0; i < 30; i++) {
    store.save(run({ id: `done${i}`, state: 'done', failure: undefined, ended: undefined }));
    store.save(run({ id: `told${i}`, failure: { kind: 'other' } }));
  }
  store.save(run({ id: 'declined', failure: LIMIT }));
  const notices = open();
  world.now = at(60);
  await notices.tick();
  world.now = ASK;
  await notices.tick();
  await press(0, false);
  // Counted from here: the notices are all dealt with, so each tick has nothing to do.
  const list = store.list.bind(store);
  let reads = 0;
  store.list = (folder, isHere) => {
    reads++;
    return list(folder, isHere);
  };
  await notices.tick();
  assert.equal(reads, 1, 'one read of the store for the whole tick');
});

test('each kind of failure has its own reason, and a run without a title shows only the workflow', async (t) => {
  const { store, world, open } = setup(t);
  const kinds: [Failure['kind'], string][] = [
    ['signIn', 'It failed: the agent is not signed in.'],
    ['billing', 'It failed: there is a problem with the billing of the account.'],
    ['server', "It failed: the agent's service is overloaded or has a problem."],
    ['other', 'It failed with an error.'],
  ];
  kinds.forEach(([kind], i) => store.save(run({ id: `k${i}`, title: kind, failure: { kind } })));
  store.save(run({ id: 'untitled', title: '' }));
  world.now = at(60);
  await open().tick();
  assert.deepEqual(
    world.posts.map((p) => p.text).sort(),
    [
      ...kinds.map(([kind, reason]) => `${LABEL(`k${kinds.findIndex(([k]) => k === kind)}`, `: ${kind}`)}\n\n${reason}\n\n${ENDING}`),
      `${LABEL('untitled', '')}\n\nIt failed with an error.\n\n${ENDING}`,
    ].sort(),
  );
});

test('a voice channel also gets the text aloud, without the slash and with a full stop after the first line', async (t) => {
  const { store, world, open } = setup(t);
  world.place = { ...PLACE, aloud: true };
  store.save(run());
  world.now = at(60);
  await open().tick();
  assert.equal(world.posts[0].to, 'U1');
  assert.equal(world.posts[0].aloud, `build: Add a login.\n\nIt failed with an error.\n\n${ENDING}`);
});

test('a run that is resumed, aborted or deleted within the minute is not posted', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ id: 'resumed' }));
  store.save(run({ id: 'aborted' }));
  store.save(run({ id: 'deleted' }));
  world.now = at(30);
  store.save(run({ id: 'resumed', state: 'working', failure: undefined, ended: undefined }));
  world.here.add('resumed');
  store.save(run({ id: 'aborted', state: 'aborted' }));
  store.delete('deleted');
  world.now = at(60);
  await open().tick();
  assert.deepEqual(world.posts, []);
});

test('a run the user stopped is neither posted nor asked about', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ state: 'suspended', failure: undefined, ended: START }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  assert.deepEqual([world.posts.length, world.askers.length], [0, 0]);
});

test('without a channel nothing is posted, neither for a failure nor for a wait', async (t) => {
  const { store, world, open } = setup(t);
  world.place = undefined;
  store.save(run({ id: 'failed' }));
  store.save(run({ id: 'waiting', state: 'working', failure: undefined, ended: undefined, limitUntil: RESET }));
  world.here.add('waiting');
  world.now = at(60);
  await open().tick();
  assert.deepEqual([world.posts, world.problems], [[], []]);
});

test('a post that fails is tried again every 30 seconds, and its problem is told once', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run());
  const notices = open();
  world.offline = new Error('getaddrinfo ENOTFOUND slack.com');
  world.now = at(60);
  await notices.tick();
  world.now = at(89);
  await notices.tick();
  assert.equal(world.attempts.length, 1, 'not before 30 seconds');
  world.now = at(90);
  await notices.tick();
  world.now = at(120);
  await notices.tick();
  assert.equal(world.attempts.length, 3);
  assert.deepEqual(world.problems, ['/build: Slack has a problem: getaddrinfo ENOTFOUND slack.com']);
  world.offline = undefined;
  world.now = at(150);
  await notices.tick();
  assert.equal(world.posts.length, 1, 'posted once the network is back');
});

test('a failed post is given up 24 hours after the failure', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run());
  const notices = open();
  world.offline = new Error('offline');
  world.now = at(60);
  await notices.tick();
  world.now = at(24 * 3600);
  await notices.tick();
  world.offline = undefined;
  world.now = at(24 * 3600 + 30);
  await notices.tick();
  assert.deepEqual([world.attempts.length, world.posts.length], [1, 0]);
});

test('an old failure that was never posted is not posted', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run());
  world.now = at(25 * 3600);
  await open().tick();
  assert.equal(world.posts.length, 0);
});

test('a run that failed before failures were kept is not posted, however recently', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ failure: undefined }));
  world.now = at(60);
  await open().tick();
  assert.equal(world.posts.length, 0);
});

test('a post that may have arrived is not sent again', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run());
  const notices = open();
  world.offline = new MaybePosted('timed out');
  world.now = at(60);
  await notices.tick();
  for (const sec of [90, 120, 150]) {
    world.now = at(sec);
    await notices.tick();
  }
  assert.equal(world.attempts.length, 1);
});

test('a failure is posted once, by one of two windows', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run());
  const first = open();
  const second = open();
  world.now = at(60);
  await first.tick();
  await second.tick();
  assert.equal(world.posts.length, 1);
});

test('a window that closes lets the other one post the failure', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run());
  const first = open();
  world.offline = new Error('offline');
  world.now = at(60);
  await first.tick();
  first.dispose();
  world.offline = undefined;
  world.now = at(90);
  await open().tick();
  assert.deepEqual([world.attempts.length, world.posts.length], [2, 1]);
});

test('an owner whose program is gone does not keep the notice', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run());
  const gone = spawnSync(process.execPath, ['-e', '']).pid!;
  fs.mkdirSync(notices, { recursive: true });
  fs.writeFileSync(path.join(notices, 'r1.owner'), JSON.stringify({ pid: gone, id: 'gone' }));
  world.now = at(60);
  await open().tick();
  assert.equal(world.posts.length, 1);
});

test('an owner file from before the Mac started does not keep the notice, even if its program runs', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run());
  const file = path.join(notices, 'r1.owner');
  fs.mkdirSync(notices, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, id: 'old' }));
  fs.utimesSync(file, 0, 0);
  world.now = at(60);
  await open().tick();
  assert.equal(world.posts.length, 1);
});

test('a tick that is still running does not start another one', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run());
  const notices = open();
  let release = () => {};
  world.gate = new Promise((resolve) => (release = resolve));
  world.now = at(60);
  const first = notices.tick();
  await notices.tick();
  release();
  await first;
  assert.equal(world.attempts.length, 1);
});

test('a wait is posted at once, with its reset time, by the window that works on the run', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ id: 'waiting', state: 'working', failure: undefined, ended: undefined, limitUntil: RESET }));
  world.here.add('waiting');
  await open().tick();
  assert.deepEqual(
    world.posts.map((p) => p.text),
    [`${LABEL('waiting')}\n\n${WAIT}`],
  );
});

test('several retries of one wait post it once, also after a restart', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ id: 'waiting', state: 'working', failure: undefined, ended: undefined, limitUntil: RESET }));
  world.here.add('waiting');
  const first = open();
  await first.tick();
  await first.tick();
  first.dispose();
  await open().tick();
  assert.equal(world.posts.length, 1);
});

test('a later reset time is posted as one more wait', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ id: 'waiting', state: 'working', failure: undefined, ended: undefined, limitUntil: RESET }));
  world.here.add('waiting');
  const notices = open();
  await notices.tick();
  store.save(run({ id: 'waiting', state: 'working', failure: undefined, ended: undefined, limitUntil: RESET + 3600_000 }));
  await notices.tick();
  assert.deepEqual(
    world.posts.map((p) => p.text.split('\n\n')[1]),
    [WAIT, WAIT.replace('14:00', '15:00')],
  );
});

test('a wait is spoken too, to the person, when the channel has a voice', async (t) => {
  const { store, world, open } = setup(t);
  world.place = { ...PLACE, aloud: true };
  store.save(run({ id: 'waiting', state: 'working', failure: undefined, ended: undefined, limitUntil: RESET }));
  world.here.add('waiting');
  await open().tick();
  assert.deepEqual([world.posts[0].to, world.posts[0].aloud], ['U1', `build: Add a login.\n\n${WAIT}`]);
});

test('a wait that is over before it could be posted is not posted', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ id: 'waiting', state: 'working', failure: undefined, ended: undefined, limitUntil: at(120) }));
  world.here.add('waiting');
  const notices = open();
  world.offline = new Error('offline');
  await notices.tick();
  world.offline = undefined;
  world.now = at(121);
  await notices.tick();
  assert.deepEqual([world.attempts.length, world.posts.length], [1, 0]);
});

test('a wait whose post may have arrived is not posted again', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ id: 'waiting', state: 'working', failure: undefined, ended: undefined, limitUntil: RESET }));
  world.here.add('waiting');
  const notices = open();
  world.offline = new MaybePosted('timed out');
  await notices.tick();
  world.offline = undefined;
  world.now = at(30);
  await notices.tick();
  world.now = at(60);
  await notices.tick();
  assert.equal(world.attempts.length, 1);
});

test('a wait that ends in a failure is posted as a failure', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ id: 'waiting', state: 'working', failure: undefined, ended: undefined, limitUntil: RESET }));
  world.here.add('waiting');
  const notices = open();
  await notices.tick();
  store.save(run({ id: 'waiting', failure: { kind: 'limit', resetsAt: RESET }, ended: at(10) }));
  world.now = at(70);
  await notices.tick();
  assert.equal(world.posts[1].text, FAILED_TEXT('It failed: the token limit is reached (429).', 'It resets on Sat 26 Dec at 14:00. I will ask you then whether to continue.', 'waiting'));
});

test('a run of another project is left alone', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ folder: '/projects/other' }));
  world.now = at(60);
  await open().tick();
  assert.deepEqual([world.posts.length, fs.existsSync(path.join(notices, 'r1.json'))], [0, false]);
});

test('a notice whose run is gone is deleted with its owner file', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run());
  const window = open();
  world.now = at(60);
  await window.tick();
  store.delete('r1');
  await window.tick();
  assert.deepEqual(fs.readdirSync(notices), []);
});

test('a notice of a run in another project is kept', async (t) => {
  const { store, open, notices } = setup(t);
  store.save(run({ id: 'other', folder: '/projects/other' }));
  fs.mkdirSync(notices, { recursive: true });
  fs.writeFileSync(path.join(notices, 'other.json'), JSON.stringify({ ended: START, told: true }));
  await open().tick();
  assert.ok(fs.existsSync(path.join(notices, 'other.json')));
});

test('after a dispose a window does nothing more', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run());
  const window = open();
  window.dispose();
  world.now = at(60);
  await window.tick();
  assert.equal(world.posts.length, 0);
});

test('a chat takes its failed run at once, and the other window waits for it', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run());
  world.chats.add('r1');
  const chat = open();
  const other = open();
  await chat.tick();
  world.now = at(60);
  await other.tick();
  assert.equal(world.posts.length, 0, 'the other window does not take it');
  await chat.tick();
  assert.equal(world.posts.length, 1, 'the chat window posts it');
});

test('a failed run without a chat or a background copy is taken after two minutes', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ background: undefined }));
  const window = open();
  world.now = at(60);
  await window.tick();
  assert.equal(world.posts.length, 0);
  world.now = at(120);
  await window.tick();
  assert.equal(world.posts.length, 1);
});

test('the notice keeps the place, the thread and that it is told', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run());
  world.now = at(60);
  await open().tick();
  const saved = JSON.parse(fs.readFileSync(path.join(notices, 'r1.json'), 'utf8')) as Notice;
  assert.deepEqual(saved, { ended: START, told: true, place: PLACE, thread: world.posts[0].ts });
});

test('an owner file that cannot be read is kept while it is under 10 seconds old', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run());
  fs.mkdirSync(notices, { recursive: true });
  const file = path.join(notices, 'r1.owner');
  fs.writeFileSync(file, 'half writ');
  // The age is real time, as the file's time stamp is, so the test sets it instead of waiting.
  const ago = (sec: number) => new Date(Date.now() - sec * 1000);
  fs.utimesSync(file, ago(5), ago(5));
  world.now = at(60);
  await open().tick();
  assert.equal(world.posts.length, 0, 'a window that may still be writing it is left alone');
  fs.utimesSync(file, ago(11), ago(11));
  await open().tick();
  assert.equal(world.posts.length, 1, 'an old unreadable owner file is taken');
});

test('dispose keeps the owner file until a post in flight is written down', async (t) => {
  const { store, world, open, notices, flush } = setup(t);
  store.save(run());
  const window = open();
  let release = () => {};
  world.gate = new Promise((resolve) => (release = resolve));
  world.now = at(60);
  const tick = window.tick();
  // A tick waits its turn in the chain, so it starts one turn later; the post then waits on the gate.
  await flush();
  window.dispose();
  assert.ok(fs.existsSync(path.join(notices, 'r1.owner')), 'still held while the post is on its way');
  release();
  await tick;
  assert.equal(fs.existsSync(path.join(notices, 'r1.owner')), false, 'released once the notice is written');
  assert.equal(JSON.parse(fs.readFileSync(path.join(notices, 'r1.json'), 'utf8')).told, true);
});

test('a problem is told once for each run, not once for all runs with the same text', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ id: 'first' }));
  store.save(run({ id: 'second' }));
  world.offline = new Error('offline');
  world.now = at(60);
  await open().tick();
  assert.deepEqual(world.problems, ['/build: Slack has a problem: offline', '/build: Slack has a problem: offline']);
});

/** The notice of a run as it is kept on disk. */
const noticeOf = (notices: string, id = 'r1') => JSON.parse(fs.readFileSync(path.join(notices, `${id}.json`), 'utf8')) as Notice;

test('after the reset the question is asked once, and the time of the first ask is kept', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK - 1;
  await window.tick();
  assert.equal(world.askers.length, 0, 'not before a minute after the reset');
  world.now = ASK;
  await window.tick();
  await window.tick();
  assert.deepEqual(
    world.askers.map((a) => a.text),
    [ASKED],
  );
  assert.equal(noticeOf(notices).asked, ASK);
});

test('the question goes to the thread of the failure message, to the person', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  const [failure, question] = world.posts;
  assert.deepEqual([question.text, question.thread, question.to], [QUESTION, failure.ts, 'U1']);
  assert.deepEqual([noticeOf(notices).thread, noticeOf(notices).after], [failure.ts, question.ts]);
});

test('a question is not asked before the failure message is posted', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ failure: { kind: 'limit', resetsAt: at(2 * 3600) } }));
  const window = open();
  world.offline = new Error('offline');
  world.now = at(60);
  await window.tick();
  world.now = at(2 * 3600) + MINUTE;
  await window.tick();
  assert.equal(world.askers.length, 0, 'the message is still not posted');
  world.offline = undefined;
  world.now = at(2 * 3600) + MINUTE + 30_000;
  await window.tick();
  assert.equal(world.posts.length, 1, 'the message is posted');
  await window.tick();
  assert.equal(world.askers.length, 1);
});

const MINUTE = 60_000;

test('a question for a reset while VS Code was closed is asked at once, however long ago', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.now = ASK;
  await open().tick();
  assert.deepEqual(
    world.askers.map((a) => a.text),
    [ASKED],
  );
  assert.deepEqual(
    world.posts.map((p) => p.text),
    [`${LABEL()}\n\n${QUESTION}`],
    'a new message, as the failure was never posted',
  );
});

test('a question that could not be posted as the failure message is a new message with the title', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.offline = new MaybePosted('timed out');
  world.now = at(60);
  await window.tick();
  world.offline = undefined;
  world.now = ASK;
  await window.tick();
  assert.deepEqual([world.posts[0].text, world.posts[0].thread], [`${LABEL()}\n\n${QUESTION}`, undefined]);
});

test('without a channel only VS Code asks', async (t) => {
  const { store, world, open } = setup(t);
  world.place = undefined;
  store.save(run({ failure: LIMIT }));
  world.now = ASK;
  await open().tick();
  assert.deepEqual([world.askers.length, world.posts.length], [1, 0]);
});

test('Telegram gets its own last line', async (t) => {
  const { store, world, open } = setup(t);
  world.place = { ...PLACE, on: 'telegram' };
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  assert.equal(world.posts[1].text, QUESTION.replace('Reply in this thread', 'Reply to this message'));
});

test('Continue resumes the run, and the thread is told that it was answered in VS Code', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  assert.deepEqual(world.resumed, ['r1']);
  assert.deepEqual([world.posts[2].text, world.posts[2].thread, world.tells], [DEALT, world.posts[0].ts, []]);
  assert.deepEqual([noticeOf(notices).over, noticeOf(notices).yes], [true, 'button']);
});

test('Not now keeps the run stopped, and the question is over', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, false);
  assert.deepEqual([world.resumed, world.posts[2].text, noticeOf(notices).over], [[], DEALT, true]);
});

test('a closed notification answers nothing, and the question stays open', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, undefined);
  world.now = ASK + MINUTE;
  await window.tick();
  assert.deepEqual([world.resumed, world.askers.length, noticeOf(notices).over], [[], 1, undefined]);
});

test('a late button does nothing once the question is over', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, false);
  await press(0, true);
  assert.deepEqual(world.resumed, []);
});

test('each run has its own question, and a yes resumes only its run', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ id: 'r1', failure: LIMIT }));
  store.save(run({ id: 'r2', failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  assert.equal(world.askers.length, 2);
  await press(0, true);
  assert.deepEqual([world.resumed, noticeOf(notices, 'r2').over], [['r1'], undefined]);
});

test('a busy chat keeps the yes, says so in VS Code, and resumes once the chat is free', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.chats.add('r1');
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  assert.deepEqual([world.resumed, world.tells], [[], [BUSY]]);
  world.busy = false;
  await window.tick();
  assert.deepEqual([world.resumed, world.tells], [['r1'], [BUSY]], 'said once');
});

test('a chat that holds another run also keeps the yes, for a run without a background copy', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT, background: undefined }));
  world.busy = true;
  const window = open();
  world.now = at(120);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  assert.deepEqual([world.resumed, world.tells], [[], [BUSY]]);
});

test('a kept yes is given up 24 hours after the question, with the note in VS Code', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.chats.add('r1');
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  world.now = ASK + DAY;
  await window.tick();
  assert.deepEqual([world.resumed, world.tells.at(-1), noticeOf(notices).over], [[], NOT_CONTINUED, true]);
});

test('a resume that throws says so in VS Code, and the error goes to the output', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.resumeError = new Error('its conversation was not saved');
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  assert.deepEqual([world.tells, noticeOf(notices).over], [[NOT_CONTINUED], true]);
  assert.ok(world.problems.some((p) => p.includes('its conversation was not saved')));
});

test('two windows: one asks, and the other takes over when it closes', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  const first = open();
  const second = open();
  world.now = at(60);
  await first.tick();
  world.now = ASK;
  await first.tick();
  await second.tick();
  assert.equal(world.askers.length, 1, 'the second window does not ask');
  first.dispose();
  await second.tick();
  assert.equal(world.askers.length, 2);
  await press(1, true);
  assert.deepEqual(world.resumed, ['r1']);
});

test('after a restart the question is not posted again, but VS Code asks again', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ failure: LIMIT }));
  const first = open();
  world.now = at(60);
  await first.tick();
  world.now = ASK;
  await first.tick();
  first.dispose();
  await open().tick();
  assert.deepEqual([world.posts.length, world.askers.length], [2, 2]);
});

test('a run resumed in VS Code meanwhile tells the thread, and a later yes does nothing', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  store.save(run({ state: 'working', failure: undefined, ended: undefined }));
  world.now = ASK + MINUTE;
  await window.tick();
  await press(0, true);
  assert.deepEqual([world.posts.at(-1)?.text, noticeOf(notices).over, world.resumed], [DEALT, true, []]);
});

test('a deleted run tells the thread the same, and its notice is removed', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  store.delete('r1');
  await window.tick();
  assert.deepEqual([world.posts.at(-1)?.text, world.posts.at(-1)?.thread, fs.readdirSync(notices)], [DEALT, world.posts[0].ts, []]);
});

test('a run aborted in VS Code while its question is open is dealt with, and a later button does nothing', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  store.save(run({ state: 'aborted', failure: undefined }));
  world.now = ASK + MINUTE;
  await window.tick();
  await press(0, true);
  assert.deepEqual([world.posts.at(-1)?.text, noticeOf(notices).over, world.resumed], [DEALT, true, []]);
});

test('a new failure with a new reset time is posted and asked again', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, false);
  const later = RESET + 3600_000;
  store.save(run({ failure: { kind: 'limit', resetsAt: later }, ended: at(600) }));
  world.now = at(660);
  await window.tick();
  world.now = later + MINUTE;
  await window.tick();
  // The failure, its question, the note of Not now, then the second failure and its question.
  assert.deepEqual([world.posts.length, world.askers.length], [5, 2]);
});

test('a channel that changed gets the question again, as a new message in the new channel', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  world.place = { ...PLACE, channel: 'C2' };
  await window.tick();
  const last = world.posts.at(-1)!;
  assert.deepEqual([last.channel, last.text, last.thread], ['C2', `${LABEL()}\n\n${QUESTION}`, undefined]);
  assert.deepEqual([noticeOf(notices).thread, noticeOf(notices).after], [last.ts, last.ts]);
});

test('a channel that was switched off posts nothing, and keeps the question open', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  world.place = undefined;
  await window.tick();
  await press(0, true);
  assert.deepEqual([world.posts.length, world.resumed, noticeOf(notices).place], [2, ['r1'], PLACE]);
});

test('a question that cannot be posted is tried again every 30 seconds', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.offline = new Error('offline');
  world.now = ASK;
  await window.tick();
  world.now = ASK + 29_000;
  await window.tick();
  assert.equal(world.attempts.length, 2, 'not before 30 seconds');
  world.now = ASK + 30_000;
  await window.tick();
  assert.equal(world.attempts.length, 3);
  world.offline = undefined;
  world.now = ASK + 60_000;
  await window.tick();
  assert.equal(world.posts.length, 2);
});

test('a question that may have arrived is not posted again, but the buttons still work', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.offline = new MaybePosted('timed out');
  world.now = ASK;
  await window.tick();
  world.offline = undefined;
  world.now = ASK + MINUTE;
  await window.tick();
  assert.equal(world.attempts.length, 2, 'the question is not sent again');
  await press(0, true);
  assert.deepEqual(world.resumed, ['r1']);
});

test('after a question that may have arrived, its replies are no longer read', async (t) => {
  const { store, world, open, say } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  world.offline = new MaybePosted('timed out');
  await window.tick();
  world.offline = undefined;
  say('yes');
  const looks = world.looks.length;
  world.now = ASK + 10_000;
  await window.tick();
  assert.deepEqual([world.looks.length - looks, world.resumed], [0, []]);
});

test('after a reply-prompt that may have arrived, later replies are no longer read', async (t) => {
  const { store, world, open, say } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  say('maybe');
  world.offline = new MaybePosted('timed out');
  world.now = ASK + 10_000;
  await window.tick();
  world.offline = undefined;
  say('yes');
  const looks = world.looks.length;
  world.now = ASK + 20_000;
  await window.tick();
  assert.deepEqual([world.looks.length - looks, world.resumed], [0, []]);
});

test('a question that is not answered is over 24 hours after it was asked, with a note in the thread', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  world.now = ASK + DAY;
  await window.tick();
  assert.deepEqual([world.posts.at(-1)?.text, world.posts.at(-1)?.thread, noticeOf(notices).over], [NO_ANSWER, world.posts[0].ts, true]);
});

test('a wait is not followed by a question', async (t) => {
  const { store, world, open } = setup(t);
  store.save(run({ id: 'waiting', state: 'working', failure: undefined, ended: undefined, limitUntil: RESET }));
  world.here.add('waiting');
  const window = open();
  await window.tick();
  world.now = ASK;
  await window.tick();
  await window.tick();
  assert.deepEqual([world.askers.length, world.posts.length], [0, 1]);
});

/** A yes or no sent as a reply in the thread. The reply itself is not tested here, so decide is called directly. */
async function replied(window: RunNotices, store: RunStore, notices: string, yes: boolean) {
  await (window as any).decide(store.list(PROJECT, () => false)[0], noticeOf(notices), yes, 'reply', PLACE);
}

test('a background run resumes when its own chat is free, though another chat is busy', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  assert.deepEqual([world.resumed, world.tells], [['r1'], []]);
});

test('a yes by reply that resumes at once is noted in the thread as Continuing', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await replied(window, store, notices, true);
  assert.deepEqual([world.resumed, world.tells, world.posts.at(-1)?.text, world.posts.at(-1)?.thread], [['r1'], [], CONTINUING, world.posts[0].ts]);
});

test('a no by reply is noted in the thread: OK, it stays stopped', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await replied(window, store, notices, false);
  assert.deepEqual([world.resumed, world.posts.at(-1)?.text, world.posts.at(-1)?.thread], [[], STAYS, world.posts[0].ts]);
});

test('a yes by reply kept while the chat is busy gets no further note when it is resumed later', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.chats.add('r1');
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await replied(window, store, notices, true);
  assert.equal(world.posts.at(-1)?.text, BUSY);
  const before = world.posts.length;
  world.busy = false;
  await window.tick();
  assert.deepEqual([world.resumed, world.posts.length], [['r1'], before]);
});

test('a kept yes by button is told in the thread once, when it is resumed', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.chats.add('r1');
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  world.busy = false;
  await window.tick();
  await window.tick();
  assert.deepEqual(
    world.posts.filter((p) => p.text === DEALT).map((p) => p.thread),
    [world.posts[0].ts],
  );
});

test('an answer when yes is already kept does nothing, and the next tick resumes the run', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.chats.add('r1');
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  world.busy = false;
  await (window as any).answer('r1', START, true);
  assert.deepEqual(world.resumed, []);
  await window.tick();
  assert.deepEqual(world.resumed, ['r1']);
});

test('a kept yes whose run failed anew is not told in its thread that it is over', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.chats.add('r1');
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await replied(window, store, notices, true);
  store.save(run({ failure: { kind: 'other' }, ended: at(600) }));
  world.now = at(660);
  await window.tick();
  assert.equal(world.posts.filter((p) => p.text === DEALT).length, 0);
});

test('a kept yes is not told in its thread when the run is resumed in VS Code meanwhile', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.chats.add('r1');
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await replied(window, store, notices, true);
  store.save(run({ state: 'working', failure: undefined, ended: undefined }));
  await window.tick();
  assert.deepEqual([world.posts.filter((p) => p.text === DEALT).length, noticeOf(notices).over], [0, true]);
});

test('a kept yes is not told in its thread when the run is deleted, and its notice is removed', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.chats.add('r1');
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await replied(window, store, notices, true);
  store.delete('r1');
  await window.tick();
  assert.deepEqual([world.posts.filter((p) => p.text === DEALT).length, fs.readdirSync(notices)], [0, []]);
});

test('a button answer whose resume throws is also noted in the thread as over, once', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.resumeError = new Error('its conversation was not saved');
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  assert.deepEqual([world.posts.filter((p) => p.text === DEALT).map((p) => p.thread), world.tells], [[world.posts[0].ts], [NOT_CONTINUED]]);
});

test('a kept button yes that is given up after 24 hours is also noted in the thread as over, once', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.chats.add('r1');
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  world.now = ASK + DAY;
  await window.tick();
  assert.deepEqual([world.posts.filter((p) => p.text === DEALT).map((p) => p.thread), world.tells.at(-1)], [[world.posts[0].ts], NOT_CONTINUED]);
});

test('a no that comes after the question is over does nothing', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, false);
  const posts = world.posts.length;
  await replied(window, store, notices, false);
  assert.equal(world.posts.length, posts);
});

test('a yes that comes after the question is over does nothing', async (t) => {
  const { store, world, open, press, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, false);
  await replied(window, store, notices, true);
  assert.deepEqual(world.resumed, []);
});

test('a yes is ignored for a notice of an earlier failure of the run', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  const listed = store.list(PROJECT, () => false)[0];
  await (window as any).decide(listed, { ...noticeOf(notices), ended: at(5) }, true, 'reply');
  assert.deepEqual(world.resumed, []);
});

test('a no for a run that was resumed meanwhile does nothing', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  const listed = store.list(PROJECT, () => false)[0];
  store.save(run({ state: 'working', failure: undefined, ended: undefined }));
  const posts = world.posts.length;
  await (window as any).decide(listed, noticeOf(notices), false, 'reply');
  assert.equal(world.posts.length, posts);
});

test('a yes for a run that was resumed meanwhile does not wait for a busy chat', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  world.chats.add('r1');
  world.busy = true;
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  const listed = store.list(PROJECT, () => false)[0];
  store.save(run({ state: 'working', failure: undefined, ended: undefined }));
  const posts = world.posts.length;
  await (window as any).decide(listed, noticeOf(notices), true, 'reply');
  assert.deepEqual([world.posts.length, world.resumed], [posts, []]);
});

test('a note without a question in a thread is not posted as a loose message', async (t) => {
  const { store, world, open, press } = setup(t);
  world.place = undefined;
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = ASK;
  await window.tick();
  world.place = PLACE;
  await press(0, true);
  assert.deepEqual([world.resumed, world.posts.length], [['r1'], 0]);
});

test('a note after the channel changed is not posted to the old thread', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  world.place = { ...PLACE, channel: 'C2' };
  await press(0, true);
  assert.deepEqual([world.resumed, world.posts.filter((p) => p.channel === 'C2').length], [['r1'], 0]);
});

test('a note goes to the thread only, not to the person again', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  await press(0, true);
  const last = world.posts.at(-1)!;
  assert.deepEqual([last.text, last.to, last.aloud, last.thread], [DEALT, undefined, undefined, world.posts[0].ts]);
});

test('a note that cannot be posted is reported once, and does not set a retry', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  world.offline = new Error('offline');
  await press(0, true);
  await window.tick();
  assert.deepEqual([world.problems.length, world.attempts.length, (window as any).retryAt.has('r1')], [1, 3, false]);
});

test('a question posted to another person clears what was heard and the silent mark', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.offline = new MaybePosted('timed out');
  world.now = ASK;
  await window.tick();
  fs.writeFileSync(path.join(notices, 'r1.json'), JSON.stringify({ ...noticeOf(notices), heard: 'yes' }));
  world.offline = undefined;
  world.place = { ...PLACE, person: 'U2' };
  await window.tick();
  const last = world.posts.at(-1)!;
  assert.deepEqual([last.to, last.thread, noticeOf(notices).silent, noticeOf(notices).heard, noticeOf(notices).after], ['U2', undefined, undefined, undefined, last.ts]);
});

test('a run that changed while a tick posts is not acted on from the list the tick took', async (t) => {
  const { store, world, open, flush } = setup(t);
  store.save(run({ id: 'r1', title: 'First' }));
  store.save(run({ id: 'r2', title: 'Second' }));
  const window = open();
  world.now = at(60);
  let release!: () => void;
  world.gate = new Promise((resolve) => (release = resolve));
  const pass = window.tick();
  await flush();
  store.save(run({ id: 'r2', title: 'Second', state: 'working', failure: undefined, ended: undefined }));
  release();
  await pass;
  assert.deepEqual(
    world.posts.map((p) => p.text),
    [`${LABEL('r1', ': First')}\n\nIt failed with an error.\n\n${ENDING}`],
  );
});

test('a run whose check throws is reported, and the other runs are still checked', async (t) => {
  const { store, world, open, notices } = setup(t);
  store.save(run({ id: 'r1', title: 'First' }));
  store.save(run({ id: 'r2', title: 'Second' }));
  // A directory where the notice of r1 should be makes its write fail, as a disk error would.
  fs.mkdirSync(path.join(notices, 'r1.json'), { recursive: true });
  const window = open();
  world.now = at(60);
  await window.tick();
  assert.deepEqual([world.posts.some((p) => p.text.includes('/build: Second')), world.problems.length], [true, 1]);
});

test('a question that VS Code cannot show is reported, not left as an unhandled rejection', async (t) => {
  const { store, world, open, flush } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.askError = new Error('no notification');
  world.now = ASK;
  await window.tick();
  await flush();
  assert.deepEqual(world.problems, ['/build: no notification']);
});

test('an answer that throws is reported, not left as an unhandled rejection', async (t) => {
  const { store, world, open, press } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  world.resumeError = new Error('resume failed');
  world.tellError = new Error('chat gone');
  await press(0, true);
  assert.ok(
    world.problems.some((p) => p === '/build: chat gone'),
    world.problems.join('\n'),
  );
});

test('dispose keeps the owner file until an answer that is being handled has finished', async (t) => {
  const { store, world, open, press, notices, flush } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  let release!: () => void;
  world.resumeGate = new Promise((resolve) => (release = resolve));
  await press(0, true);
  window.dispose();
  const owner = path.join(notices, 'r1.owner');
  assert.equal(fs.existsSync(owner), true, 'kept while the answer waits');
  release();
  await flush();
  assert.equal(fs.existsSync(owner), false);
});

const ASK_AGAIN = 'Reply yes to continue it, or no to leave it.';
const NOT_HEARD = 'I could not understand that. Say it again, or write it.';
const heard = (text: string) => `I heard: “${text}”. Is that right?`;

/** A run that failed on a limit, with the question asked and posted in its thread. */
async function asked(s: ReturnType<typeof setup>) {
  s.store.save(run({ failure: LIMIT }));
  const window = s.open();
  s.world.now = at(60);
  await window.tick();
  s.world.now = ASK;
  await window.tick();
  return window;
}

test('a yes that Kim writes in the thread resumes the run', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('yes');
  s.world.now = ASK + 10_000;
  await window.tick();
  assert.deepEqual(s.world.resumed, ['r1']);
  assert.deepEqual([s.world.posts.at(-1)!.text, s.world.posts.at(-1)!.thread], [CONTINUING, s.world.posts[0].ts]);
});

test('yes, but skip the tests is not a yes, and Kim is asked for a plain yes or no', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('yes, but skip the tests');
  s.world.now = ASK + 10_000;
  await window.tick();
  assert.deepEqual([s.world.resumed, s.world.posts.at(-1)!.text], [[], ASK_AGAIN]);
});

test('a no that Kim writes in the thread leaves the run stopped and says so', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('no');
  s.world.now = ASK + 10_000;
  await window.tick();
  assert.deepEqual([s.world.resumed, s.world.posts.at(-1)!.text], [[], STAYS]);
});

test('a yes from someone else in the thread is ignored', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  const count = s.world.posts.length;
  s.say('yes', { person: 'U2' });
  s.world.now = ASK + 10_000;
  await window.tick();
  assert.deepEqual([s.world.resumed, s.world.posts.length], [[], count]);
});

test('an unclear answer is asked again once, and a later yes resumes the run', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('maybe');
  s.world.now = ASK + 10_000;
  await window.tick();
  s.world.now = ASK + 20_000;
  await window.tick();
  assert.equal(s.world.posts.filter((p) => p.text === ASK_AGAIN).length, 1, 'asked once');
  s.say('yes');
  s.world.now = ASK + 30_000;
  await window.tick();
  assert.deepEqual(s.world.resumed, ['r1']);
});

test('a button press after Kim said yes in the thread does nothing more', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('yes');
  s.world.now = ASK + 10_000;
  await window.tick();
  await s.press(0, true);
  assert.deepEqual(s.world.resumed, ['r1']);
});

test('a spoken yes is read back, and a written yes after it confirms it', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('yes', { spoken: true });
  s.world.now = ASK + 10_000;
  await window.tick();
  assert.deepEqual([s.world.resumed, s.world.posts.at(-1)!.text], [[], heard('yes')]);
  s.say('yes');
  s.world.now = ASK + 20_000;
  await window.tick();
  assert.deepEqual(s.world.resumed, ['r1']);
});

test('a spoken yes that is read back and then denied asks the question again', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('yes', { spoken: true });
  s.world.now = ASK + 10_000;
  await window.tick();
  s.say('no');
  s.world.now = ASK + 20_000;
  await window.tick();
  assert.deepEqual([s.world.resumed, s.world.posts.at(-1)!.text], [[], QUESTION]);
});

test('a voice message that cannot be understood asks again and reports its problem', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('', { spoken: true, problem: 'The audio was empty.' });
  s.world.now = ASK + 10_000;
  await window.tick();
  assert.deepEqual([s.world.posts.at(-1)!.text, s.world.problems], [NOT_HEARD, ['/build: The audio was empty.']]);
});

test('a reply that cannot be posted is tried again with the same reply', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('maybe');
  s.world.offline = new Error('offline');
  s.world.now = ASK + 10_000;
  await window.tick();
  s.world.offline = undefined;
  s.world.now = ASK + 45_000;
  await window.tick();
  assert.equal(s.world.posts.filter((p) => p.text === ASK_AGAIN).length, 1);
});

test('replies are read on every tick for ten minutes after the question, then every 29 seconds', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  const looks = () => s.world.looks.length;
  const seen: number[] = [];
  for (const sec of [10_000, 20_000, 11 * 60_000, 11 * 60_000 + 10_000, 11 * 60_000 + 30_000]) {
    const before = looks();
    s.world.now = ASK + sec;
    await window.tick();
    seen.push(looks() - before);
  }
  assert.deepEqual(seen, [1, 1, 1, 0, 1]);
});

test('a restarted window still reads the replies to a question that was asked', async (t) => {
  const s = setup(t);
  const first = await asked(s);
  first.dispose();
  s.say('yes');
  const second = s.open();
  s.world.now = ASK + 10_000;
  await second.tick();
  assert.deepEqual(s.world.resumed, ['r1']);
});

test('a reply is read again after a look that failed, as the network may be back', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('yes');
  s.world.replyError = new Error('offline');
  s.world.now = ASK + 10_000;
  await window.tick();
  assert.deepEqual([s.world.resumed, s.world.problems.length], [[], 1]);
  s.world.replyError = undefined;
  s.world.now = ASK + 20_000;
  await window.tick();
  assert.deepEqual(s.world.resumed, ['r1']);
});

test('a reply in a channel that is no longer the place of the workflow is not read', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('yes');
  s.world.place = { ...PLACE, channel: 'C2' };
  const before = s.world.looks.length;
  s.world.now = ASK + 10_000;
  await window.tick();
  assert.deepEqual([s.world.resumed, s.world.looks.slice(before).map((l) => l.channel)], [[], ['C2']]);
});

/**
 * Starts a tick `sec` after the question, and holds its look for a reply. The test changes what it needs, then calls `finish`,
 * which lets the look go on and waits for the tick.
 */
async function lookDuring(s: ReturnType<typeof setup>, window: RunNotices, sec: number) {
  let release!: () => void;
  s.world.lookGate = new Promise((resolve) => (release = resolve));
  const looks = s.world.looks.length;
  s.world.now = ASK + sec;
  const tick = window.tick();
  await s.flush();
  assert.equal(s.world.looks.length, looks + 1, 'the tick is waiting for the reply');
  return {
    async finish() {
      s.world.lookGate = undefined;
      release();
      await tick;
    },
  };
}

test('a run resumed in VS Code while its reply is read gets no answer to it, and the thread is told once', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('maybe');
  const look = await lookDuring(s, window, 10_000);
  s.store.save(run({ state: 'working', failure: undefined, ended: undefined }));
  await look.finish();
  s.world.now = ASK + 20_000;
  await window.tick();
  const last = s.world.posts.at(-1)!;
  assert.deepEqual([s.world.posts.some((p) => p.text === ASK_AGAIN), last.text, last.thread, s.world.resumed], [false, DEALT, s.world.posts[0].ts, []]);
});

test('a run resumed in VS Code while its yes is read is not resumed again, and the thread is told once', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('yes');
  const look = await lookDuring(s, window, 10_000);
  s.store.save(run({ state: 'working', failure: undefined, ended: undefined }));
  await look.finish();
  s.world.now = ASK + 20_000;
  await window.tick();
  const last = s.world.posts.at(-1)!;
  assert.deepEqual([s.world.resumed, s.world.posts.some((p) => p.text === CONTINUING), last.text], [[], false, DEALT]);
});

test('a yes read from a channel that changed meanwhile does not resume the run, and the question goes to the new channel', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('yes');
  const look = await lookDuring(s, window, 10_000);
  s.world.place = { ...PLACE, channel: 'C2' };
  await look.finish();
  s.world.now = ASK + 20_000;
  await window.tick();
  const last = s.world.posts.at(-1)!;
  assert.deepEqual([s.world.resumed, last.channel, last.text], [[], 'C2', `${LABEL()}\n\n${QUESTION}`]);
});

test('an unclear reply read from a channel that changed meanwhile is not answered in the old thread', async (t) => {
  const s = setup(t);
  const window = await asked(s);
  s.say('maybe');
  const look = await lookDuring(s, window, 10_000);
  s.world.place = { ...PLACE, channel: 'C2' };
  await look.finish();
  s.world.now = ASK + 20_000;
  await window.tick();
  const last = s.world.posts.at(-1)!;
  assert.deepEqual([s.world.posts.some((p) => p.channel === 'C1' && p.text === ASK_AGAIN), s.world.resumed, last.channel, last.text], [false, [], 'C2', `${LABEL()}\n\n${QUESTION}`]);
});

test('the whole story: a limit is posted, a new window asks after the reset, a yes resumes once, and a new failure is posted and asked again', async (t) => {
  const { store, world, open, say, notices } = setup(t);
  // The run ends at the limit, and the store keeps the failure with its reset time.
  store.save(run({ failure: LIMIT }));
  const first = open();
  world.now = at(60);
  await first.tick();
  assert.equal(world.posts.length, 1, 'the failure is posted');
  // VS Code is restarted before the reset, so a new window takes over.
  first.dispose();
  const second = open();
  world.now = ASK - 1;
  await second.tick();
  assert.equal(world.askers.length, 0, 'not asked before the reset');
  world.now = ASK;
  await second.tick();
  assert.deepEqual(
    world.askers.map((a) => a.text),
    [ASKED],
  );
  // Kim says yes in the thread. The run is resumed once, and then works again, as the host makes it.
  say('yes');
  world.now = ASK + 10_000;
  await second.tick();
  assert.deepEqual(world.resumed, ['r1']);
  store.save(run({ state: 'working', failure: undefined, ended: undefined }));
  world.now = ASK + 20_000;
  await second.tick();
  assert.deepEqual(world.resumed, ['r1'], 'resumed once');
  // The run fails at the limit again, with a new reset time: a new notice, posted and asked about again.
  const next = RESET + DAY;
  store.save(run({ failure: { kind: 'limit', resetsAt: next }, ended: ASK + 30_000 }));
  world.now = ASK + 90_000;
  await second.tick();
  world.now = next + MINUTE;
  await second.tick();
  assert.deepEqual(
    world.posts.map((p) => p.text),
    [
      FAILED_TEXT('It failed: the token limit is reached (429).', 'It resets on Sat 26 Dec at 14:00. I will ask you then whether to continue.'),
      QUESTION,
      CONTINUING,
      FAILED_TEXT('It failed: the token limit is reached (429).', 'It resets on Sun 27 Dec at 14:00. I will ask you then whether to continue.'),
      QUESTION,
    ],
  );
  assert.deepEqual([world.askers.length, world.resumed, noticeOf(notices).ended], [2, ['r1'], ASK + 30_000]);
});

test('before the reset, “continue with” another model resumes the run at once with it', async (t) => {
  const { store, world, open, say } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  assert.equal(world.posts.length, 1);
  say('continue with sonnet');
  world.now = at(70);
  await window.tick();
  assert.deepEqual([world.resumed, world.models], [['r1'], ['sonnet']]);
  assert.equal(world.posts.at(-1)!.text, 'Continuing with Sonnet 4.6. It goes on in VS Code.');
  assert.equal(world.posts.at(-1)!.thread, world.posts[0].ts);
  world.now = ASK;
  await window.tick();
  assert.equal(world.askers.length, 0, 'nothing is asked after the reset');
});

test('before the reset, a model it does not have and other words get help, and only a model then counts', async (t) => {
  const { store, world, open, say } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  say('continue with gpt-9');
  world.now = at(70);
  await window.tick();
  assert.equal(
    world.posts.at(-1)!.text,
    "I don't know “gpt-9” as a model of Claude or as another agent you are signed in to, or it fits more than one. It has Opus 4.7, Sonnet 4.6. Reply “continue with” and one of them.",
  );
  say('yes');
  world.now = at(80);
  await window.tick();
  assert.equal(world.posts.at(-1)!.text, `The limit has not reset yet. ${WITH_ANOTHER}`);
  assert.deepEqual(world.resumed, [], 'a yes before the reset continues nothing');
  say('go on with opus 4.7');
  world.now = at(90);
  await window.tick();
  assert.deepEqual(world.models, ['opus']);
});

test('a limit without a reset time can continue with another model for a day', async (t) => {
  const { store, world, open, say } = setup(t);
  store.save(run({ failure: { kind: 'limit' } }));
  const window = open();
  world.now = at(60);
  await window.tick();
  assert.equal(world.posts[0].text, FAILED_TEXT('It failed: the token limit is reached (429).'));
  world.now = at(60) + DAY;
  await window.tick();
  say('continue with sonnet');
  const looks = world.looks.length;
  world.now = at(70) + DAY;
  await window.tick();
  assert.deepEqual([world.looks.length - looks, world.resumed], [0, []], 'after a day nothing more is read');

  store.save(run({ id: 'r2', failure: { kind: 'limit' }, ended: at(100) + DAY }));
  world.now = at(160) + DAY;
  await window.tick();
  say('continue with sonnet');
  world.now = at(170) + DAY;
  await window.tick();
  assert.deepEqual([world.resumed, world.models], [['r2'], ['sonnet']]);
});

test('after the reset, the question also takes another model, and a busy chat keeps it with the yes', async (t) => {
  const { store, world, open, say } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  world.now = ASK;
  await window.tick();
  assert.match(world.posts.at(-1)!.text, /^The token limit should have reset/);
  // Its conversation is open in the chat, which works on something else.
  world.chats.add('r1');
  world.busy = true;
  say('continue with sonnet');
  world.now = ASK + 10_000;
  await window.tick();
  assert.deepEqual([world.posts.at(-1)!.text, world.resumed], [BUSY, []]);
  world.busy = false;
  world.now = ASK + 20_000;
  await window.tick();
  assert.deepEqual([world.resumed, world.models], [['r1'], ['sonnet']]);
});

test('other failures listen for no model', async (t) => {
  const { store, world, open, say } = setup(t);
  store.save(run({ failure: { kind: 'server' } }));
  const window = open();
  world.now = at(60);
  await window.tick();
  say('continue with sonnet');
  world.now = at(70);
  await window.tick();
  assert.deepEqual([world.looks.length, world.resumed], [0, []]);
});

test('before the reset, “continue with codex” hands the run to another agent at once, for this run only', async (t) => {
  const { store, world, open, say } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  assert.match(world.posts[0].text, /Another agent can take over too, such as “continue with codex”/);
  say('continue with codex');
  world.now = at(70);
  await window.tick();
  assert.deepEqual([world.resumed, world.models, world.agents], [['r1'], [undefined], ['codex']]);
  assert.equal(world.posts.at(-1)!.text, 'Continuing with Codex. It goes on in VS Code.');
});

test('review: a notice that waits for a reply says so, so that a plain message in its chat answers no other run', async (t) => {
  const { store, world, open, say } = setup(t);
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  assert.deepEqual(
    window.listening().map((a) => [a.on, a.channel, a.tag]),
    [[PLACE.on, PLACE.channel, 'r1']],
  );
  say('continue with sonnet');
  world.now = at(70);
  await window.tick();
  assert.deepEqual(window.listening(), [], 'answered: nothing waits any more');
});

test('review: another agent is offered only when the user is signed in to one', async (t) => {
  const { store, world, open } = setup(t);
  world.others = [];
  store.save(run({ failure: LIMIT }));
  const window = open();
  world.now = at(60);
  await window.tick();
  assert.ok(!world.posts[0].text.includes('Another agent can take over'), world.posts[0].text);
  assert.match(world.posts[0].text, /continue with sonnet/);
});

/** A run that is done, ten minutes after it began. */
const done = (over: Partial<Run> = {}) => run({ state: 'done', failure: undefined, summary: 'The login works.', ended: at(10), updated: at(10), ...over });
const COMPLETED = `${LABEL()}\n\nCompleted after 10 min.\n\nThe login works.\n\nOpen Runs in VS Code for the rest.`;

test('a completed run is posted once, a minute after it ended, with its time and what the lead said', async (t) => {
  const { store, world, open } = setup(t);
  const window = open();
  await window.tick();
  store.save(done());
  world.now = at(69);
  await window.tick();
  assert.equal(world.posts.length, 0);
  world.now = at(70);
  await window.tick();
  await window.tick();
  window.dispose();
  await open().tick();
  assert.deepEqual(
    world.posts.map((p) => [p.channel, p.to, p.text]),
    [['C1', 'U1', COMPLETED]],
  );
});

test('a completed run says which checks failed, what to look at first, and how many files changed', async (t) => {
  const { store, world, open } = setup(t);
  await open().tick();
  store.save(
    done({
      summary: 'x'.repeat(5000),
      // Stopped for eight of its ten minutes.
      paused: 8 * 60_000,
      files: [{ path: 'a.ts', made: true }],
      report: {
        checks: [
          { name: 'npm test', result: 'failed' },
          { name: 'lint', result: 'passed' },
        ],
        look: [
          { title: 'The token is not encrypted', why: '', severity: 'high' },
          { title: 'A long name', why: '', severity: 'low' },
        ],
      },
    }),
  );
  world.now = at(70);
  await open().tick();
  const [, head, summary, ...rest] = world.posts[0].text.split('\n\n');
  assert.equal(head, 'Completed after 2 min. 1 file changed.');
  assert.equal(summary, `${'x'.repeat(1500)}…`);
  assert.deepEqual(rest, ['Checks that failed: npm test', 'Look at this first: The token is not encrypted', 'Open Runs in VS Code for the rest.']);
});

test('runs that were completed before Antiphon told about them are not posted, nor those of more than a day ago', async (t) => {
  const { store, world, open } = setup(t);
  store.save(done({ id: 'old', ended: START - 3600_000 }));
  const window = open();
  await window.tick();
  assert.deepEqual(world.posts, []);
  store.save(done({ id: 'missed' }));
  world.now = at(10) + DAY;
  await window.tick();
  assert.deepEqual(world.posts, []);
});

test('a run completed just before its window closed is posted by the next one', async (t) => {
  const { store, world, open } = setup(t);
  const window = open();
  await window.tick();
  store.save(done());
  window.dispose();
  world.now = at(3600);
  await open().tick();
  assert.equal(world.posts.length, 1);
});

test('two windows post a completed run once', async (t) => {
  const { store, world, open } = setup(t);
  const [a, b] = [open(), open()];
  await a.tick();
  store.save(done());
  world.now = at(70);
  await Promise.all([a.tick(), b.tick()]);
  assert.equal(world.posts.length, 1);
});

test('a completed run whose result comes in another way, or that has no channel, is not posted, also not later', async (t) => {
  const { store, world, open } = setup(t);
  const window = open();
  await window.tick();
  store.save(done());
  store.save(done({ id: 'r2' }));
  world.now = at(70);
  world.answered = true;
  await window.tick();
  world.answered = false;
  world.heard = true;
  store.save(done({ id: 'r4' }));
  await window.tick();
  world.heard = false;
  store.save(done({ id: 'r3' }));
  world.place = undefined;
  await window.tick();
  world.place = PLACE;
  await window.tick();
  assert.deepEqual(world.posts, []);
});

test('a completed run is tried again while the chat app cannot be reached, but not if the post may have arrived', async (t) => {
  const { store, world, open } = setup(t);
  const window = open();
  await window.tick();
  store.save(done());
  world.offline = new Error('offline');
  world.now = at(70);
  await window.tick();
  await window.tick();
  assert.equal(world.attempts.length, 1);
  world.offline = new MaybePosted('maybe');
  world.now = at(100);
  await window.tick();
  world.offline = undefined;
  world.now = at(200);
  await window.tick();
  assert.deepEqual([world.attempts.length, world.posts.length], [2, 0]);
});

test('a voice channel only hears that a run is completed, not its whole summary', async (t) => {
  const { store, world, open } = setup(t);
  world.place = { ...PLACE, aloud: true };
  const window = open();
  await window.tick();
  store.save(done());
  world.now = at(70);
  await window.tick();
  assert.equal(world.posts[0].aloud, 'build: Add a login.\n\nCompleted after 10 min.');
});

/** A run that failed at a limit, in a window that lets it go on by itself, with its failure posted. */
async function alone(t: TestContext, over: Partial<Run> = {}) {
  const s = setup(t);
  s.world.alone = true;
  // Its chat is here, so its failure is posted after a minute.
  s.world.chats.add('r1');
  s.store.save(run({ failure: LIMIT, ...over }));
  const window = s.open();
  s.world.now = at(60);
  await window.tick();
  return { ...s, window };
}
const WENT_ON = 'The token limit has reset, so it goes on in VS Code.';
const ALONE = 'It resets on Sat 26 Dec at 14:00. It goes on by itself then. Reply no to leave it stopped.';

test('after the reset a run goes on by itself, once, and the user is told instead of asked', async (t) => {
  const { store, world, window, open } = await alone(t);
  assert.equal(world.posts[0].text, FAILED_TEXT('It failed: the token limit is reached (429).', ALONE));
  world.now = ASK - 1;
  await window.tick();
  assert.deepEqual(world.resumed, [], 'not before a minute after the reset');
  world.now = ASK;
  await window.tick();
  // The store still says failed, as it does until the agent has started: also another window must not resume it again.
  await window.tick();
  window.dispose();
  await open().tick();
  assert.deepEqual([world.resumed, world.models, world.askers.length], [['r1'], [undefined], 0]);
  assert.deepEqual(world.tells, ['The token limit has reset, so /build: Add a login goes on.']);
  assert.deepEqual([world.posts.length, world.posts[1].text, world.posts[1].thread], [2, WENT_ON, world.posts[0].ts]);
  assert.equal(store.list(PROJECT, () => false).length, 1);
});

test('without a channel a run goes on by itself too', async (t) => {
  const s = setup(t);
  s.world.alone = true;
  s.world.place = undefined;
  s.store.save(run({ failure: LIMIT }));
  s.world.now = ASK;
  await s.open().tick();
  assert.deepEqual([s.world.resumed, s.world.posts.length], [['r1'], 0]);
});

test('a no before the reset leaves the run stopped, and anything unclear says how', async (t) => {
  const { world, window, say } = await alone(t);
  say('hm');
  world.now = at(70);
  await window.tick();
  assert.equal(world.posts[1].text, `The limit has not reset yet. It goes on by itself then. Reply no to leave it stopped. ${WITH_ANOTHER}`);
  say('no');
  world.now = at(80);
  await window.tick();
  assert.equal(world.posts[2].text, STAYS);
  world.now = ASK;
  await window.tick();
  assert.deepEqual([world.resumed, world.askers.length], [[], 0]);
});

test('a run that the user gave up or resumed before the reset does not go on by itself', async (t) => {
  for (const state of ['aborted', 'working'] as const) {
    const { store, world, window } = await alone(t);
    store.save(run({ state, failure: undefined }));
    world.now = ASK;
    await window.tick();
    assert.deepEqual([world.resumed, world.askers.length], [[], 0], state);
  }
});

test('while its chat is busy a run waits, and a no still counts', async (t) => {
  for (const no of [false, true]) {
    const { world, window, say } = await alone(t, { background: undefined });
    world.busy = true;
    world.now = ASK;
    await window.tick();
    assert.deepEqual([world.resumed, world.askers.length, world.posts.length], [[], 0, 1]);
    if (no) say('no');
    world.now = ASK + MINUTE;
    await window.tick();
    world.busy = false;
    world.now = ASK + 2 * MINUTE;
    await window.tick();
    assert.deepEqual([world.resumed, world.posts[1].text], no ? [[], STAYS] : [['r1'], WENT_ON]);
  }
});

test('the Mac has to be awake for a run that goes on by itself within hours, not for one that waits for days or for the user', async (t) => {
  const { store, world, open } = setup(t);
  world.alone = true;
  const notices = open();
  const fail = async (resetsAt?: number, now = at(60)) => {
    store.save(run({ failure: { kind: 'limit', resetsAt } }));
    world.now = now;
    await notices.tick();
    return notices.goesOnSoon();
  };
  assert.equal(notices.goesOnSoon(), false, 'nothing failed');
  assert.equal(await fail(at(5 * 3600)), true);
  world.now = at(5 * 3600 + 30);
  assert.equal(notices.goesOnSoon(), true, 'until it goes on, a minute after the reset');
  world.now = at(5 * 3600 + 61);
  await notices.tick();
  assert.deepEqual([world.resumed, notices.goesOnSoon()], [['r1'], false], 'it went on, so it counts as a run that works');
  store.save(run({ state: 'working', failure: undefined, ended: undefined }));
  assert.equal(notices.goesOnSoon(), false);
});

test('the Mac stays awake for such a run also while the chat app can’t be reached', async (t) => {
  const { store, world, open } = setup(t);
  world.alone = true;
  world.offline = new Error('no network');
  world.reset = at(3 * 3600);
  const notices = open();
  // The failure doesn't say when, so that was looked up.
  store.save(run({ failure: { kind: 'limit' } }));
  world.now = at(60);
  await notices.tick();
  assert.deepEqual([world.posts.length, notices.goesOnSoon()], [0, true]);
  world.offline = undefined;
  world.now = at(600);
  await notices.tick();
  assert.equal(world.posts.length, 1, 'and it is still told');
  assert.match(world.posts[0].text, /It goes on by itself then/);
  assert.equal(notices.goesOnSoon(), true);
});

test('the Mac may sleep while a limit resets only in days, or the user has to say yes', async (t) => {
  const { store, world, open } = setup(t);
  world.alone = true;
  const notices = open();
  store.save(run({ failure: { kind: 'limit', resetsAt: at(3 * 24 * 3600) } }));
  world.now = at(60);
  await notices.tick();
  assert.equal(notices.goesOnSoon(), false, 'three days');
  world.now = at(3 * 24 * 3600 - 3600);
  assert.equal(notices.goesOnSoon(), true, 'an hour before');
  world.alone = false;
  assert.equal(notices.goesOnSoon(), false, 'the user is asked first');
  world.alone = true;
  store.save(run({ failure: { kind: 'other' } }));
  assert.equal(notices.goesOnSoon(), false, 'another failure');
  store.save(run({ failure: { kind: 'limit' } }));
  assert.equal(notices.goesOnSoon(), false, 'nobody knows when');
});

test('a day after the reset, or without a reset time, no run goes on by itself', async (t) => {
  const late = await alone(t);
  late.world.now = RESET + DAY;
  await late.window.tick();
  assert.deepEqual([late.world.resumed, late.world.askers.length], [[], 1]);
  // The question is open now, so its answer counts, whatever the clock says.
  late.world.now = ASK;
  await late.window.tick();
  assert.deepEqual(late.world.resumed, []);
  const unknown = await alone(t, { failure: { kind: 'limit' } });
  assert.equal(unknown.world.posts[0].text, FAILED_TEXT('It failed: the token limit is reached (429).'));
  unknown.world.now = ASK;
  await unknown.window.tick();
  assert.deepEqual([unknown.world.resumed, unknown.world.askers.length], [[], 0]);
});

test('a run that cannot go on by itself is told in VS Code and in the thread, and not tried again', async (t) => {
  const { world, window } = await alone(t);
  world.resumeError = new Error('its conversation was not saved');
  world.now = ASK;
  await window.tick();
  world.resumeError = undefined;
  await window.tick();
  assert.deepEqual([world.resumed, world.tells, world.alerts], [[], [], ['The token limit has reset, but /build: Add a login could not be continued.']]);
  assert.deepEqual([world.posts[1].text, world.problems], [NOT_CONTINUED, ['/build: its conversation was not saved']]);
});

test('a run that hits a limit right after it went on, three times in a row, is asked about', async (t) => {
  const { store, world, window } = await alone(t);
  let reset = RESET;
  /** It fails again so long after it went on, at a limit that resets an hour later. */
  const again = async (after: number) => {
    const ended = world.now + after;
    reset = ended + 60 * MINUTE;
    store.save(run({ failure: { kind: 'limit', resetsAt: reset }, ended }));
    world.now = ended + MINUTE;
    await window.tick();
    world.now = reset + MINUTE;
    await window.tick();
  };
  world.now = ASK;
  await window.tick();
  await again(MINUTE);
  await again(MINUTE);
  // It worked for an hour, so the count begins anew.
  await again(60 * MINUTE);
  await again(MINUTE);
  await again(MINUTE);
  assert.deepEqual([world.resumed.length, world.askers.length], [6, 0]);
  await again(MINUTE);
  assert.deepEqual([world.resumed.length, world.askers.length], [6, 1]);
  assert.match(world.posts.at(-2)!.text, /I will ask you then whether to continue\./);
});

/** A run of Copilot that failed at a limit without saying when it resets. */
function untimed(t: TestContext, reset: number | Error | undefined, over: Partial<Run> = {}) {
  const s = setup(t);
  s.world.alone = true;
  s.world.reset = reset;
  s.world.chats.add('r1');
  s.store.save(run({ agent: 'copilot', failure: { kind: 'limit' }, ...over }));
  s.world.now = at(60);
  return s;
}

test('a reset time that the failure does not say is looked up once, and the run goes on then, also in a new window', async (t) => {
  for (const place of [PLACE, undefined]) {
    const { world, open } = untimed(t, RESET);
    world.place = place;
    const window = open();
    await window.tick();
    if (place) assert.match(world.posts[0].text, /It resets on Sat 26 Dec at 14:00\. It goes on by itself then\./);
    await window.tick();
    window.dispose();
    world.now = ASK - 1;
    const next = open();
    await next.tick();
    assert.deepEqual(world.resumed, []);
    world.now = ASK;
    await next.tick();
    assert.deepEqual([world.resumed, world.resetAsked, world.askers.length], [['r1'], ['copilot'], 0]);
  }
});

test('without a reset time in the plan either, or if it cannot be read, the run stays stopped', async (t) => {
  for (const reset of [undefined, new Error('offline')]) {
    const { world, open } = untimed(t, reset);
    const window = open();
    await window.tick();
    assert.match(world.posts[0].text, /Open Runs in VS Code to read more and to resume it\./);
    world.now = ASK;
    await window.tick();
    assert.deepEqual([world.resumed, world.askers.length, world.problems], [[], 0, []]);
  }
});

test('nothing is looked up for another failure, or if the failure says the time itself', async (t) => {
  for (const failure of [{ kind: 'billing' }, LIMIT] as Failure[]) {
    const { world, open } = untimed(t, at(3600), { failure });
    await open().tick();
    assert.deepEqual([world.posts.length, world.resetAsked], [1, []]);
  }
});

test('a time that was looked up counts only for that failure', async (t) => {
  const { store, world, open } = untimed(t, at(3600));
  const window = open();
  await window.tick();
  world.now = at(3660);
  await window.tick();
  assert.equal(world.resumed.length, 1);
  world.reset = undefined;
  store.save(run({ agent: 'copilot', failure: { kind: 'limit' }, ended: at(9000) }));
  world.now = at(9060);
  await window.tick();
  world.now = ASK;
  await window.tick();
  assert.deepEqual([world.resumed.length, world.resetAsked.length], [1, 2]);
});

test('a run resumed while its reset time is looked up is not posted', async (t) => {
  const { store, world, open } = untimed(t, RESET);
  const window = open();
  (window as any).host.resetOf = async () => {
    store.save(run({ agent: 'copilot', state: 'working', failure: undefined, ended: undefined }));
    return RESET;
  };
  await window.tick();
  assert.deepEqual(world.posts, []);
});

test('after a limit of a month the user is asked', async (t) => {
  const reset = START + 20 * DAY;
  const { world, open } = untimed(t, reset);
  const window = open();
  await window.tick();
  assert.match(world.posts[0].text, /I will ask you then whether to continue\./);
  world.now = reset + MINUTE;
  await window.tick();
  assert.deepEqual([world.resumed, world.askers.length], [[], 1]);
});

/** An agent of the first step that a limit stopped. */
const stopped = (id: string, by?: string, more: object = {}) => ({
  id,
  name: 'dev',
  title: id,
  step: 0,
  status: 'failed' as const,
  started: START - 1000,
  ended: START,
  failure: { kind: 'limit' as const },
  ...(by && { by }),
  ...more,
});

test('the limits of all programs that the stopped sub-agents ran with are looked up', async (t) => {
  const look = async (agents: ReturnType<typeof stopped>[], failure: Partial<Failure> = {}) => {
    const { world, open } = untimed(t, RESET, { agent: 'claude', at: 0, failure: { kind: 'limit', agents: agents.length, ...failure }, agents });
    await open().tick();
    return world.resetAsked;
  };
  assert.deepEqual(await look([stopped('a', 'Antigravity'), stopped('b', 'Antigravity')]), ['antigravity']);
  assert.deepEqual(await look([stopped('a')]), ['claude']);
  assert.deepEqual(await look([stopped('a', 'Antigravity'), stopped('b', 'Codex'), stopped('c')]), ['claude', 'codex', 'antigravity']);
  const timed = { failure: LIMIT };
  assert.deepEqual(await look([stopped('a', undefined, timed), stopped('b', 'Codex')], { resetsAt: RESET }), ['codex'], 'Claude said it itself');
  assert.deepEqual(await look([stopped('a', undefined, timed)], { resetsAt: RESET }), []);
  const old = stopped('b', 'Codex', { started: START - 9000, ended: START - 8000 });
  assert.deepEqual(await look([stopped('a', 'Antigravity'), old], { agents: 1 }), ['antigravity'], 'the run did not fail over the old one');
});

test('with several programs a run goes on after the last reset, and not if one is unknown', async (t) => {
  const HOUR = 60 * MINUTE;
  // Claude said its time itself. Codex resets later, earlier, or doesn't say.
  for (const [codex, goesOn] of [
    [RESET + HOUR, RESET + HOUR + MINUTE],
    [RESET - HOUR, ASK],
    [undefined, undefined],
  ]) {
    const { world, open } = untimed(t, codex, {
      agent: 'claude',
      at: 0,
      failure: { kind: 'limit', resetsAt: RESET, agents: 2 },
      agents: [stopped('a', undefined, { failure: LIMIT }), stopped('b', 'Codex')],
    });
    const window = open();
    await window.tick();
    world.now = (goesOn ?? RESET + 3 * HOUR) - 1;
    await window.tick();
    assert.deepEqual([world.resumed, world.askers.length], [[], 0]);
    world.now++;
    await window.tick();
    assert.deepEqual(world.resumed, goesOn ? ['r1'] : []);
  }
});
