import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { EventEmitter } from 'node:events';
import type { Message } from '../../src/messengers/api';
import type { Letter } from '../../src/live/mail';
import type { LiveAsk, LiveWindow } from '../../src/live/registry';
import { AskOutside } from '../../src/runs/askOutside';
import { parseCommand } from '../../src/remote/commands';
import { RemoteDesk, type DeskChat } from '../../src/remote/desk';
import { RemotePlace } from '../../src/remote/place';
import { pickChat, RemoteRouter } from '../../src/remote/router';
import type { AskPlace } from '../../src/workflows/api';
import { fakeConversation, tick } from '../helpers/conversation';

const tmp = (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// ---- Questions across windows (the leftovers of PR #4)

const PLACE: AskPlace = { on: 'telegram', channel: '13', name: 'Kim', person: '13', personName: 'Kim' };
const TRACK = { name: '/build', steps: [{ title: 'Plan', agents: ['Plan'] }, { title: 'Build', agents: ['dev'] }], offBoard: true };

function asking(t: TestContext, o: { elsewhere?: LiveAsk[]; remote?: boolean; notices?: LiveAsk[]; onLook?: () => void } = {}) {
  const posts: { text: string; thread?: string }[] = [];
  const replies: { ts: number; text: string; tagged?: string; plain?: boolean }[] = [];
  const looked: { tag?: string; plain?: boolean }[] = [];
  let now = 100;
  const a = new AskOutside({
    waits: { after: 10, settled: 10, every: 10 },
    place: () => PLACE,
    elsewhere: () => o.elsewhere ?? [],
    alsoWaiting: () => o.notices ?? [],
    isRemote: () => !!o.remote,
    messenger: async () => ({
      post: async (_c, text, more = {}) => (posts.push({ text, ...more }), String(++now)),
      replyBy: async (_p, _c, _t, after, tag, plain) => {
        looked.push({ tag, plain });
        o.onLook?.();
        return replies.find((r) => r.ts > Number(after) && (r.tagged ? !!tag?.startsWith(r.tagged) : !r.plain || plain));
      },
    }),
    problem: () => {},
  });
  t.after(() => a.dispose());
  const run = (id: string, title: string) => {
    const f = fakeConversation();
    const inside = f.conversation as any;
    inside.tracker.requested(title, TRACK, true);
    inside.tracker.job = { run: { id, workflow: '/build', title, folder: '/projects/app', state: 'working', steps: TRACK.steps, at: 0, agents: [] }, request: inside.tracker.request, begun: true };
    a.follow(f.conversation);
    t.after(() => f.conversation.dispose());
    return f;
  };
  const reply = (text: string, more = {}) => void replies.push({ ts: ++now, text, ...more });
  return { a, posts, replies, looked, run, reply };
}

test('windows: an id that also fits a question in another window answers neither, until more is written', async (t) => {
  const elsewhere: LiveAsk[] = [{ on: 'telegram', channel: '13', label: '[web · /build: Add a page · 1a2b9999]', tag: '1a2b9999', ts: '1' }];
  const s = asking(t, { elsewhere });
  const f = s.run('1a2b3c4d-0000-4000-8000-000000000000', 'Add a login');
  const result = f.questions(1);
  await tick(40);
  s.reply('Blue', { tagged: '1a2b' });
  await tick(40);
  assert.equal(result.done, undefined, 'a guess must not decide for the run in the other window');
  assert.match(s.posts.at(-1)!.text, /^“1a2b” is the start of more than one run/);
  s.reply('Red', { tagged: '1a2b3' });
  await tick(40);
  assert.deepEqual(result.answers, { Q0: 'Red' });
});

test('windows: a plain message answers the only question that waits in the chat, and says which one took it', async (t) => {
  const s = asking(t);
  const f = s.run('1a2b3c4d-0000-4000-8000-000000000000', 'Add a login');
  const result = f.questions(1);
  await tick(40);
  assert.equal(s.looked.at(-1)?.plain, true, 'only this question waits, in all windows');
  assert.deepEqual(s.a.waiting().map((w) => [w.on, w.channel, w.tag]), [['telegram', '13', '1a2b3c4d']], 'the other windows are told what waits');
  s.reply('Blue', { plain: true });
  await tick(40);
  assert.deepEqual(result.answers, { Q0: 'Blue' });
  assert.equal(s.posts.at(-1)!.text, 'Got it for /build: Add a login: Blue', 'a mistake would be seen');
});

test('windows: with two questions in the chat, or one in another window, a plain message answers neither', async (t) => {
  const s = asking(t);
  const one = s.run('1a2b3c4d-0000-4000-8000-000000000000', 'Add a login');
  const two = s.run('7c9d0000-0000-4000-8000-000000000000', 'Add a logout');
  const a = one.questions(1);
  const b = two.questions(1);
  await tick(40);
  assert.ok(s.looked.length && s.looked.every((l) => !l.plain));
  s.reply('Blue', { plain: true });
  await tick(40);
  assert.deepEqual([a.done, b.done], [undefined, undefined]);

  const other = asking(t, { elsewhere: [{ on: 'telegram', channel: '13', label: '[x]', ts: '1' }] });
  other.run('aaaa0000-0000-4000-8000-000000000000', 'Fix it').questions(1);
  await tick(40);
  assert.ok(other.looked.every((l) => !l.plain), 'another window asks in the same chat');
});

test('windows: in the remote chat a plain message is never an answer, as it goes to the picked chat', async (t) => {
  const s = asking(t, { remote: true });
  s.run('1a2b3c4d-0000-4000-8000-000000000000', 'Add a login').questions(1);
  await tick(40);
  assert.ok(s.looked.length && s.looked.every((l) => !l.plain));
});

// ---- Commands

test('commands: the slash forms, and the same words without the slash only in their exact form', () => {
  const c = (text: string, bot?: string) => {
    const p = parseCommand(text, bot);
    return p && ('other' in p ? 'other bot' : p.command);
  };
  assert.deepEqual(c('/sessions'), { kind: 'sessions' });
  assert.deepEqual(c('sessions'), { kind: 'sessions' }, 'Slack and Discord');
  assert.deepEqual(c('/use 2'), { kind: 'use', n: 2 });
  assert.deepEqual(c('use 2'), { kind: 'use', n: 2 });
  assert.equal(c('use the other approach'), undefined, 'a sentence is a message');
  assert.deepEqual(c('/use off'), { kind: 'unuse' });
  assert.deepEqual(c('/new antiphon'), { kind: 'new', project: 'antiphon' });
  assert.deepEqual(c('/ask workflow-admin how are my runs?'), { kind: 'ask', name: 'workflow-admin', text: 'how are my runs?' });
  assert.equal(c('ask him later'), undefined, 'without the slash, ask is always a message');
  assert.deepEqual(c('/with memory-keeper'), { kind: 'with', name: 'memory-keeper' });
  assert.deepEqual(c('/with off'), { kind: 'without' });
  assert.deepEqual(c('/resume 1a2b sonnet'), { kind: 'resume', run: '1a2b', with: 'sonnet' });
  assert.deepEqual(c('/resume 1A2B codex gpt-5'), { kind: 'resume', run: '1a2b', with: 'codex gpt-5' });
  assert.equal(c('/resume soon'), undefined, 'not an id');
  assert.deepEqual(c('/run morning report'), { kind: 'run', name: 'morning report' });
  assert.deepEqual(c('/waiting'), { kind: 'waiting' });
  assert.deepEqual(c('/sessions@work_bot', 'work_bot'), { kind: 'sessions' });
  assert.equal(c('/sessions@home_bot', 'work_bot'), 'other bot', 'a group with one bot per Mac: only that one answers');
  assert.equal(c('/frobnicate'), undefined);
  assert.equal(c('run the tests'), undefined);
});

// ---- The router

function windowOf(id: string, more: Partial<LiveWindow> = {}): LiveWindow {
  return { id, pid: 1, app: 'Visual Studio Code', folder: `/p/${id}`, project: id, chats: [], runs: [], asks: [], assistants: [], schedules: [], beat: 0, ...more };
}

function routing(t: TestContext, windows: LiveWindow[]) {
  const dir = tmp(t);
  const sent: { window: string; letter: Letter }[] = [];
  const posted: string[] = [];
  const problems: string[] = [];
  const inbox: Message[] = [];
  let id = 0;
  const router = new RemoteRouter(dir, {
    place: () => PLACE,
    messenger: async () => ({
      read: async (_c, { cursor }) => ({ messages: inbox.filter((m) => Number(m.id) > Number(cursor ?? 0)), cursor: inbox.at(-1)?.id ?? cursor }),
      post: async (_c, text) => (posted.push(text), 'x'),
    }),
    windows: () => windows,
    send: (window, letter) => void sent.push({ window, letter }),
    mac: 'MacBook Pro',
    bot: async () => 'my_bot',
    problem: (text) => void problems.push(text),
  });
  const write = async (text: string, more: Partial<Message> = {}) => {
    inbox.push({ id: String(++id), text, author: 'Kim', authorId: '13', trusted: true, url: '', at: new Date().toISOString(), ...more });
    await router.tick();
  };
  return { dir, router, sent, posted, problems, write };
}

const chat = (id: string, title: string, more = {}) => ({ id, title, agent: 'Claude', model: 'Opus 4.7', busy: false, waiting: false, ...more });

test('router: /sessions lists the chats of all windows, /use picks one, and then a message goes to its window', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests'), chat('c2', 'Docs', { busy: true })] }), windowOf('web', { app: 'Visual Studio Code - Insiders', chats: [chat('c3', 'Landing page')] })];
  const r = routing(t, windows);
  await r.write('/sessions');
  assert.equal(r.posted.at(-1), [
    'MacBook Pro: 3 open chats',
    '1. antiphon (VS Code) · Fix the tests · Claude, Opus 4.7 · idle',
    '2. antiphon (VS Code) · Docs · Claude, Opus 4.7 · busy',
    '3. web (Insiders) · Landing page · Claude, Opus 4.7 · idle',
  ].join('\n'));
  await r.write('/use 3');
  assert.equal(r.posted.at(-1), 'Now talking to [web · Landing page]. Write what you want it to do.');
  await r.write('make the button blue');
  assert.deepEqual(r.sent, [{ window: 'web', letter: { kind: 'say', chat: 'c3', text: 'make the button blue', from: { on: 'telegram', channel: '13', person: '13' } } }]);
  assert.equal(r.router.state().pick?.chat, 'c3', 'kept by id, so it survives a new list');
});

test('router: without a pick a message gets the list, and a busy chat takes it after its turn', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests', { busy: true })] })];
  const r = routing(t, windows);
  await r.write('hello');
  assert.match(r.posted.at(-1)!, /^MacBook Pro: 1 open chat\n1\. antiphon · Fix the tests[\s\S]*Pick one with \/use/);
  assert.equal(r.sent.length, 0);
  await r.write('/use 1');
  await r.write('and the docs');
  assert.equal(r.posted.at(-1), '[antiphon · Fix the tests] is busy. Your message goes in when it has finished.');
  assert.equal(r.sent.length, 1, 'it still goes, and waits in that window');
});

test('router: only the chosen person counts, an app never, and an answer to a run is left to its window', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')], asks: [{ on: 'telegram', channel: '13', label: '[antiphon · /fix · 1a2b3c4d]', tag: '1a2b3c4d', ts: '4' }] })];
  const r = routing(t, windows);
  await r.write('/use 1');
  await r.write('do it', { authorId: '14', author: 'Sam' });
  await r.write('I am a bot', { app: true });
  await r.write('1a2b yes');
  assert.equal(r.sent.length, 0);
  await r.write('go on');
  assert.equal(r.sent.length, 1);
});

test('router: a picked chat that closed says so and lists the rest; /use off stops', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests'), chat('c2', 'Docs')] })];
  const r = routing(t, windows);
  await r.write('/use 2');
  windows[0].chats.pop();
  await r.write('still there?');
  assert.match(r.posted.at(-1)!, /^“Docs” is no longer open\.\n\nMacBook Pro: 1 open chat/);
  assert.equal(r.router.state().pick, undefined);
  await r.write('/use 1');
  await r.write('/use off');
  await r.write('hello');
  assert.equal(r.sent.length, 0);
});

test('router: each message is handled once, also when the next window takes over', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')] })];
  const r = routing(t, windows);
  await r.write('/use 1');
  await r.write('one');
  await r.router.tick();
  await r.router.tick();
  assert.equal(r.sent.length, 1);
  const next = new RemoteRouter(r.dir, { place: () => PLACE, messenger: async () => ({ read: async () => ({ messages: [{ id: '2', text: 'one', author: 'Kim', authorId: '13', trusted: true, url: '', at: '' }] }), post: async () => 'x' }), windows: () => windows, send: (w, l) => void r.sent.push({ window: w, letter: l }), mac: 'M', problem: () => {} });
  await next.tick();
  assert.equal(r.sent.length, 1, 'it was done already');
});

test('router: /new, /waiting, /assistants, /ask and /with go to the right project', async (t) => {
  const windows = [
    windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')], assistants: ['workflow-admin', 'memory-keeper'], asks: [{ on: 'telegram', channel: '13', label: '[antiphon · /fix: Login · 1a2b3c4d]', tag: '1a2b3c4d', ts: '3' }] }),
    windowOf('web', { assistants: ['workflow-admin'] }),
  ];
  const r = routing(t, windows);
  await r.write('/new web');
  assert.deepEqual(r.sent.at(-1), { window: 'web', letter: { kind: 'new', from: { on: 'telegram', channel: '13', person: '13' } } });
  await r.write('/new nothing');
  assert.match(r.posted.at(-1)!, /^No window has the project nothing open/);
  await r.write('/waiting');
  assert.match(r.posted.at(-1)!, /^MacBook Pro: 1 waiting for you\n- \[antiphon · \/fix: Login · 1a2b3c4d\]/);
  await r.write('/assistants');
  assert.equal(r.posted.at(-1)!.split('\n').slice(0, 3).join('\n'), 'Assistants of the open projects:\n- antiphon: workflow-admin, memory-keeper\n- web: workflow-admin');
  await r.write('/ask workflow-admin how are my runs?');
  assert.match(r.posted.at(-1)!, /is in more than one project: antiphon, web/, 'it asks which project');
  await r.write('/use 1');
  await r.write('/ask workflow-admin how are my runs?');
  assert.deepEqual(r.sent.at(-1), { window: 'antiphon', letter: { kind: 'ask', assistant: 'workflow-admin', text: 'how are my runs?', from: { on: 'telegram', channel: '13', person: '13' }, author: 'you' } }, 'the picked chat’s project');
  await r.write('/with memory-keeper');
  await r.write('what did we decide?');
  assert.equal((r.sent.at(-1)!.letter as any).assistant, 'memory-keeper');
  await r.write('/with off');
  await r.write('back to work');
  assert.equal(r.sent.at(-1)!.letter.kind, 'say');
});

test('router: /resume goes to the window that knows the run, and /run to the window with the schedule', async (t) => {
  const windows = [
    windowOf('antiphon', { runs: [{ id: '1a2b3c4d-x', workflow: '/fix', title: 'Login', state: 'failed', agent: 'claude' }], schedules: [{ id: 's1', name: 'Morning report', next: Date.parse('2026-12-27T08:00:00Z') }] }),
    windowOf('web', { runs: [{ id: '1a2b9999-y', workflow: '/fix', title: 'Page', state: 'suspended', agent: 'codex' }] }),
  ];
  const r = routing(t, windows);
  await r.write('/resume 1a2b');
  assert.match(r.posted.at(-1)!, /more than one run/);
  await r.write('/resume 1a2b3 codex');
  assert.deepEqual(r.sent.at(-1), { window: 'antiphon', letter: { kind: 'resume', run: '1a2b3c4d-x', with: 'codex', from: { on: 'telegram', channel: '13', person: '13' } } });
  await r.write('/resume ffff');
  assert.match(r.posted.at(-1)!, /No open window knows a run that starts with ffff/);
  await r.write('/schedules');
  assert.match(r.posted.at(-1)!, /^Schedules:\n- antiphon: Morning report, next /);
  await r.write('/run morning report');
  assert.deepEqual(r.sent.at(-1)!.letter, { kind: 'schedule', schedule: 's1', from: { on: 'telegram', channel: '13', person: '13' } });
});

test('router: a command for another bot is left to it, and a spoken message is never a command', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')] })];
  const r = routing(t, windows);
  await r.write('/sessions@home_bot');
  assert.equal(r.posted.length, 0);
  await r.write('/use 1');
  await r.write('/sessions', { spoken: true });
  assert.deepEqual(r.sent.at(-1)!.letter, { kind: 'say', chat: 'c1', text: '/sessions', from: { on: 'telegram', channel: '13', person: '13' } }, 'it goes to the chat as words');
  await r.write('/use@home_bot 1');
  assert.equal(r.router.state().pick, undefined, 'the other Mac took the pick, so this one drops its own');
  await r.write('/help');
  assert.match(r.posted.at(-1)!, /^What you can write here:/);
});

test('router: a window that opens a new chat picks it', (t) => {
  const r = routing(t, []);
  fs.writeFileSync(path.join(r.dir, 'state.json'), JSON.stringify({ done: [], list: [] }));
  pickChat(r.dir, { window: 'w', chat: 'c9', title: 'New chat' });
  assert.equal(r.router.state().pick?.chat, 'c9');
});

test('the remote place is kept for all installs, and only a valid one', (t) => {
  const file = path.join(tmp(t), 'remote.json');
  const store = new RemotePlace(file);
  store.write(PLACE);
  assert.deepEqual(store.read(), PLACE);
  store.write({ ...PLACE, channel: 'not a chat' });
  assert.equal(store.read(), undefined);
});

// ---- The window's side

class FakeChat extends EventEmitter {
  busy = false;
  waitingForAnswer = false;
  title: string | undefined;
  sent: string[] = [];
  async sendText(text: string) {
    this.sent.push(text);
    this.busy = true;
  }
  /** The agent answers, and its turn ends. */
  answer(text: string) {
    this.emit('assistantText', text);
    this.busy = false;
    this.emit('assistantEnd');
  }
}

function desk() {
  const c = new FakeChat();
  const posts: string[] = [];
  const picks: string[] = [];
  const key = {};
  const deskChat: DeskChat = { key, title: 'Fix the tests', agent: 'Claude', model: 'Opus', opened: c as any, open: () => c as any };
  const d = new RemoteDesk({
    project: 'antiphon',
    window: 'w1',
    chats: () => [deskChat],
    newChat: () => ({ key: {}, title: 'New chat', agent: 'Claude', model: '', open: () => c as any }),
    messenger: async () => ({ post: async (_ch, text) => (posts.push(text), '1') }),
    ask: async (name, text) => ({ text: `${name} says: ${text.length} letters`, remember: ['runs are fine'] }),
    resume: async (run, w) => `Resumed ${run}${w ? ` with ${w}` : ''}.`,
    runSchedule: async (id) => `Started ${id}.`,
    place: () => PLACE,
    picked: (p) => void picks.push(p.chat),
    problem: () => {},
  });
  return { c, d, posts, picks, id: () => d.chats()[0].id };
}

const FROM = { on: 'telegram', channel: '13', person: '13' } as const;

test('desk: a message is typed into its chat, and the answer is posted when the turn ends, with whose it is', async () => {
  const s = desk();
  await s.d.receive({ kind: 'say', chat: s.id(), text: 'run the tests', from: FROM });
  assert.deepEqual(s.c.sent, ['run the tests']);
  s.c.answer('All 640 pass.');
  await tick(5);
  assert.deepEqual(s.posts, ['[antiphon · Fix the tests]\n\nAll 640 pass.']);
  assert.deepEqual(s.d.placeOf(s.c as any), { on: 'telegram', channel: '13', name: 'the remote chat', person: '13', personName: 'you' }, 'its questions go to the remote chat for a while');
});

test('desk: a message for a busy chat waits for the end of the turn, and a command is not passed on as one', async () => {
  const s = desk();
  s.c.busy = true;
  await s.d.receive({ kind: 'say', chat: s.id(), text: '/clear', from: FROM });
  assert.deepEqual(s.c.sent, []);
  s.c.answer('Done with the other thing.');
  await tick(5);
  assert.deepEqual(s.c.sent, ['From my phone: /clear'], 'a stranger’s /clear must not reach the agent as a command');
});

test('desk: a closed chat, another remote chat, a new chat, an assistant, a resume and a schedule', async () => {
  const s = desk();
  await s.d.receive({ kind: 'say', chat: 'gone', text: 'x', from: FROM });
  assert.match(s.posts.at(-1)!, /^That chat was closed/);
  await s.d.receive({ kind: 'say', chat: s.id(), text: 'x', from: { ...FROM, channel: '99' } });
  assert.deepEqual(s.c.sent, [], 'the user chose another chat since');
  await s.d.receive({ kind: 'new', from: FROM });
  assert.equal(s.picks.length, 1);
  await s.d.receive({ kind: 'ask', assistant: 'workflow-admin', text: 'how?', from: FROM, author: 'you' });
  assert.equal(s.posts.at(-1), '[antiphon · workflow-admin]\n\nworkflow-admin says: 4 letters\n\nIt keeps in mind:\n- runs are fine');
  await s.d.receive({ kind: 'resume', run: '1a2b', with: 'codex', from: FROM });
  assert.equal(s.posts.at(-1), 'Resumed 1a2b with codex.');
  await s.d.receive({ kind: 'schedule', schedule: 's1', from: FROM });
  assert.equal(s.posts.at(-1), 'Started s1.');
});

test('a chat that is used from the remote chat asks its questions there at once, labelled with its title', async (t) => {
  const posts: string[] = [];
  const replies: { ts: number; text: string }[] = [];
  let now = 100;
  const a = new AskOutside({
    waits: { after: 10_000, settled: 10, every: 10 },
    place: () => undefined,
    chatPlace: () => PLACE,
    isRemote: () => true,
    messenger: async () => ({ post: async (_c, text) => (posts.push(text), String(++now)), replyBy: async (_p, _c, _t, after) => replies.find((r) => r.ts > Number(after)) }),
    problem: () => {},
  });
  t.after(() => a.dispose());
  const f = fakeConversation();
  t.after(() => f.conversation.dispose());
  f.conversation.title = 'Fix the tests';
  a.follow(f.conversation);
  const result = f.questions(1);
  await tick(40);
  assert.match(posts[0] ?? '', /^\[Fix the tests\]\n\n\*\*Q0\*\*/, 'not after a minute: the user is away from the Mac');
  replies.push({ ts: ++now, text: '2' });
  await tick(40);
  assert.deepEqual(result.answers, { Q0: 'Blue' });
});

// ---- Review fixes

test('review: two routers at once, as when a slow poll outlasted a heartbeat, type each phone message in once', async (t) => {
  const dir = tmp(t);
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')] })];
  const inbox: Message[] = ['/use 1', 'one', 'two', 'three'].map((text, i) => ({ id: String(i + 1), text, author: 'Kim', authorId: '13', trusted: true, url: '', at: '' }));
  const sent: string[] = [];
  let gate!: () => void;
  const slow = new Promise<void>((r) => (gate = r));
  const make = (wait: boolean) =>
    new RemoteRouter(dir, {
      place: () => PLACE,
      messenger: async () => ({ read: async () => (wait && (await slow), { messages: inbox }), post: async () => 'x' }),
      windows: () => windows,
      send: (_w, l) => void (l.kind === 'say' && sent.push(l.text)),
      mac: 'M',
      stillOwner: () => true,
      problem: () => {},
    });
  const a = make(true);
  const b = make(false);
  const first = a.tick();
  await b.tick();
  gate();
  await first;
  assert.deepEqual(sent, ['one', 'two', 'three'], 'the second router finds them done');
});

test('review: a router that lost its lease while it read stops before the next message', async (t) => {
  const dir = tmp(t);
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')] })];
  let owner = true;
  const sent: string[] = [];
  const r = new RemoteRouter(dir, {
    place: () => PLACE,
    messenger: async () => ({ read: async () => ({ messages: ['/use 1', 'one', 'two'].map((text, i) => ({ id: String(i + 1), text, author: 'Kim', authorId: '13', trusted: true, url: '', at: '' })) }), post: async () => ((owner = false), 'x') }),
    windows: () => windows,
    send: (_w, l) => void sent.push(l.kind),
    mac: 'M',
    stillOwner: () => owner,
    problem: () => {},
  });
  await r.tick();
  assert.deepEqual(sent, [], 'after /use it was no longer the owner, so the new owner types the rest');
  assert.deepEqual(r.state().done, ['1']);
});

test('review: in the remote chat a Telegram reply to the agent’s answer goes to the chat, and a reply to a question does not', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')], asks: [{ on: 'telegram', channel: '13', label: '[antiphon · /fix · 1a2b3c4d]', tag: '1a2b3c4d', ts: '40' }] })];
  const r = routing(t, windows);
  await r.write('/use 1');
  await r.write('and also the docs', { replyTo: '41' });
  assert.deepEqual(r.sent.map((x) => x.letter.kind), ['say'], 'a reply to its answer');
  await r.write('Blue', { replyTo: '40' });
  assert.equal(r.sent.length, 1, 'the reply to the question is for the run that asked');
  await r.write('who wrote this?', { authorId: undefined });
  assert.equal(r.sent.length, 1, 'a message whose author is not known is refused');
});

test('re-review: a reply to an answered question, an old notice or the first part of a long question is no message for the chat', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')], asks: [{ on: 'telegram', channel: '13', label: '[antiphon · /fix · 1a2b3c4d]', tag: '1a2b3c4d', ts: '40' }] })];
  const r = routing(t, windows);
  await r.write('/use 1');
  const posts = r.posted.length;
  // The first part of a long question that still waits: the window that asked takes it, as it knows all the parts.
  await r.write('Blue', { replyTo: '39', replyToLine: '[antiphon · /fix: Fix the login · 1a2b3c4d]' });
  assert.deepEqual([r.sent.length, r.posted.length], [0, posts], 'not for the chat, and nothing said');
  // A question that was answered, or a notice about a run that waits for nothing.
  await r.write('yes', { replyTo: '30', replyToLine: '[antiphon · /build: Other · 9f9f0000]' });
  assert.equal(r.sent.length, 0, 'not typed into the chat');
  assert.equal(r.posted.at(-1), 'That question is not waiting any more, so it did not go into the chat. /waiting lists what waits now.');
  // A reply to the chat's own answer still goes to it.
  await r.write('and the docs', { replyTo: '41', replyToLine: '[antiphon · Fix the tests]' });
  assert.deepEqual(r.sent.map((x) => x.letter.kind), ['say']);
});

test('re-review: Telegram tells the first line of the bot message a reply is to', async () => {
  const KIM = { id: 13, first_name: 'Kim', is_bot: false };
  const CHAT = { id: 13, type: 'private', first_name: 'Kim' };
  const updates = [{ update_id: 1, message: { message_id: 50, date: 2_000_000_000, from: KIM, chat: CHAT, text: 'yes', reply_to_message: { message_id: 49, from: { id: 123456, is_bot: true }, text: '[antiphon · /build · 9f9f0000]\n\nShall I go on?' } } }];
  const get = (async (url: string) => {
    const method = url.split('/').at(-1)!;
    const result = method === 'getUpdates' ? updates : method === 'getMe' ? { id: 123456, is_bot: true, username: 'my_bot' } : KIM;
    return new Response(JSON.stringify({ ok: true, result }));
  }) as typeof fetch;
  const { Telegram } = await import('../../src/messengers/telegram');
  const api = new Telegram('123456:abcdefghij-klmnopqrst_uv', get, 1);
  const [m] = (await api.read('13', { from: '2020-01-01T00:00:00Z', word: '', replies: true })).messages;
  assert.deepEqual([m.replyTo, m.replyToLine], ['49', '[antiphon · /build · 9f9f0000]']);
});

test('review: Telegram gives replies to the bot to the remote chat only when asked, with what they reply to', async () => {
  const KIM = { id: 13, first_name: 'Kim', is_bot: false };
  const CHAT = { id: 13, type: 'private', first_name: 'Kim' };
  const updates = [{ update_id: 1, message: { message_id: 50, date: 2_000_000_000, from: KIM, chat: CHAT, text: 'more please', reply_to_message: { message_id: 49, from: { id: 123456, is_bot: true } } } }];
  const get = (async (url: string) => {
    const method = url.split('/').at(-1)!;
    const result = method === 'getUpdates' ? updates : method === 'getMe' ? { id: 123456, is_bot: true, username: 'my_bot' } : KIM;
    return new Response(JSON.stringify({ ok: true, result }));
  }) as typeof fetch;
  const { Telegram } = await import('../../src/messengers/telegram');
  const api = new Telegram('123456:abcdefghij-klmnopqrst_uv', get, 1);
  assert.equal((await api.read('13', { from: '2020-01-01T00:00:00Z', word: '' })).messages.length, 0, 'the Inbox still leaves them to workflows');
  const [m] = (await api.read('13', { from: '2020-01-01T00:00:00Z', word: '', replies: true })).messages;
  assert.deepEqual([m.text, m.replyTo], ['more please', '49']);
});

test('review: a chat whose end of turn never came is still answered, and what waited goes in', async () => {
  const s = desk();
  s.c.sendText = async (text: string) => void (s.c.sent.push(text), (s.c.busy = true));
  await s.d.receive({ kind: 'say', chat: s.id(), text: 'first', from: FROM });
  await s.d.receive({ kind: 'say', chat: s.id(), text: 'second', from: FROM });
  s.c.emit('assistantText', 'Half done.');
  s.c.busy = false; // the turn failed, and no end of turn came
  s.d.tick(Date.now() + 1000);
  await tick(5);
  assert.deepEqual(s.posts, [], 'not while it may still be settling');
  s.d.tick(Date.now() + 11_000);
  await tick(5);
  assert.deepEqual(s.posts, ['[antiphon · Fix the tests]\n\nHalf done.']);
  assert.deepEqual(s.c.sent, ['first', 'second'], 'and the next message went in');
});

test('re-review: a first message that takes a while to start the agent is not answered early as idle', async () => {
  const s = desk();
  let started!: () => void;
  // The agent takes more than ten seconds to start, and the chat is not busy until it has.
  s.c.sendText = (text: string) => new Promise<void>((done) => ((started = () => (s.c.sent.push(text), (s.c.busy = true), done())), undefined));
  void s.d.receive({ kind: 'say', chat: s.id(), text: 'run the tests', from: FROM });
  await tick(5);
  s.d.tick(Date.now() + 11_000);
  s.d.tick(Date.now() + 60_000);
  await tick(5);
  assert.deepEqual(s.posts, [], 'nothing is posted while the message is still going in');
  started();
  await tick(5);
  s.d.tick(Date.now() + 11_000);
  await tick(5);
  assert.deepEqual(s.posts, [], 'and nothing while it works');
  s.c.answer('All pass.');
  await tick(5);
  assert.deepEqual(s.posts, ['[antiphon · Fix the tests]\n\nAll pass.']);
});

test('review: a plain “yes” is no answer while a failure notice waits for one in the same chat', async (t) => {
  const s = asking(t, { notices: [{ on: 'telegram', channel: '13', label: '[app · /build: Other · 9f9f0000]', tag: '9f9f0000', ts: '5' }] });
  const result = s.run('1a2b3c4d-0000-4000-8000-000000000000', 'Add a login').questions(1);
  await tick(40);
  assert.ok(s.looked.length && s.looked.every((l) => !l.plain));
  s.reply('yes', { plain: true });
  await tick(40);
  assert.equal(result.done, undefined, 'the yes was meant for the notice');
});

test('review: a plain message is checked again after it was read, as another question may have begun to wait', async (t) => {
  const o = { elsewhere: [] as LiveAsk[], onLook: () => {} };
  const s = asking(t, o);
  const result = s.run('1a2b3c4d-0000-4000-8000-000000000000', 'Add a login').questions(1);
  await tick(40);
  s.reply('Blue', { plain: true });
  // While the reply is read, another window posts its question in the same chat.
  o.onLook = () => void o.elsewhere.push({ on: 'telegram', channel: '13', label: '[web]', ts: '9' });
  await tick(40);
  assert.equal(result.done, undefined);
});
