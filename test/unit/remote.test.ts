import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { EventEmitter } from 'node:events';
import type { AskView } from '@antiphon/shared/agents/common/asks';
import type { Message } from '@antiphon/shared/messengers/api';
import type { LiveAsk, LiveChat, LiveWindow } from '@antiphon/core/live/registry';
import { AskOutside } from '@antiphon/core/runs/askOutside';
import { parseCommand } from '@antiphon/core/remote/commands';
import { RemoteDesk, type DeskChat } from '@antiphon/core/remote/desk';
import type { HubContext } from '@antiphon/core/hub/context';
import { remoteHandlers } from '@antiphon/core/remote/handlers';
import { RemotePlace } from '@antiphon/core/remote/place';
import { isOpening, endLetters, LedgerFile, openedChat, passOn, takeLetters, type Letter } from '@antiphon/core/remote/ledger';
import { RemoteRouter } from '@antiphon/core/remote/router';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import { fakeConversation, tick } from '../helpers/conversation';

const tmp = (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// ---- Questions across windows (the leftovers of PR #4)

const PLACE: AskPlace = { on: 'telegram', channel: '13', name: 'Kim', person: '13', personName: 'Kim' };
const TRACK = {
  name: '/build',
  steps: [
    { title: 'Plan', agents: ['Plan'] },
    { title: 'Build', agents: ['dev'] },
  ],
  offBoard: true,
};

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
  assert.deepEqual(
    s.a.waiting().map((w) => [w.on, w.channel, w.tag]),
    [['telegram', '13', '1a2b3c4d']],
    'the other windows are told what waits',
  );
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
  assert.ok(
    other.looked.every((l) => !l.plain),
    'another window asks in the same chat',
  );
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
  assert.deepEqual(c('/newchat'), { kind: 'newchat' });
  assert.deepEqual(c('newchat'), { kind: 'newchat' }, 'Slack and Discord');
  assert.deepEqual(c('/newchat web'), { kind: 'newchat', named: true }, 'it says that it takes no name');
  assert.deepEqual(c('newchat please'), { kind: 'newchat', named: true }, 'no sentence begins like that');
  assert.equal(c('new chat please'), undefined);
  assert.deepEqual(c('/new antiphon'), { kind: 'new', project: 'antiphon' }, 'the old name is still known, to say the new one');
  assert.deepEqual(c('/new'), { kind: 'new', project: '' });
  assert.equal(c('new page please'), undefined);
  assert.deepEqual(c('/newcode my-shop'), { kind: 'newcode', project: 'my-shop' });
  assert.deepEqual(c('newcode my-shop'), { kind: 'newcode', project: 'my-shop' });
  assert.deepEqual(c('/newcode my shop'), { kind: 'newcode', project: 'my shop' }, 'the user is told why that is no name');
  assert.deepEqual(c('newcode my shop'), { kind: 'newcode', project: 'my shop' }, 'never to the agent, which might make the folder somewhere else');
  assert.equal(c('the newcode is broken'), undefined);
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
  return { id, pid: 1, app: 'Visual Studio Code', folder: `/p/${id}`, project: id, chats: [], runs: [], asks: [], assistants: [], schedules: [], beat: 0, remote: 2, opens: true, ...more };
}

/** `take`: the windows take what is for them at once, as they do every few seconds. */
function routing(t: TestContext, windows: LiveWindow[], { take = true, on = 'telegram' as AskPlace['on'], alone = 0 } = {}) {
  const dir = tmp(t);
  const file = new LedgerFile(dir);
  const sent: { window: string; letter: Letter; id: string }[] = [];
  const posted: string[] = [];
  const problems: string[] = [];
  const inbox: Message[] = [];
  const o = { now: undefined as number | undefined, offline: false, since: undefined as number | undefined, off: false };
  let id = 0;
  const router = new RemoteRouter(
    file,
    {
      place: () => (o.off ? undefined : { ...PLACE, on, ...(on === 'slack' && { channel: 'C1' }) }),
      since: () => o.since,
      messenger: async () => ({
        read: async (_c, { cursor, from }) => ({ messages: inbox.filter((m) => (cursor ? Number(m.id) > Number(cursor) : m.at >= from!)), cursor: inbox.at(-1)?.id ?? cursor }),
        post: async (_c, text) => {
          if (o.offline) throw new Error('offline');
          return (posted.push(text), 'x');
        },
        postPicture: async (_c, picture, text) => void posted.push(`${text} (${picture})`),
      }),
      windows: () => windows,
      mac: 'MacBook Pro',
      bot: async () => 'my_bot',
      now: () => o.now ?? Date.now(),
      status: async () => ({ text: '1 working' }),
      problem: (text) => void problems.push(text),
    },
    alone,
  );
  const ticks = async (n = 1) => {
    for (let i = 0; i < n; i++) await router.tick();
    const fresh = file.read().letters.filter((l) => !sent.some((s) => s.id === l.id));
    sent.push(...fresh.map(({ window, letter, id }) => ({ window, letter, id })));
    if (take)
      endLetters(
        file,
        fresh.filter((l) => l.letter.kind !== 'new' && l.letter.kind !== 'newcode').map((l) => l.id),
      );
  };
  const write = async (text: string, more: Partial<Message> = {}) => {
    inbox.push({ id: String(++id), text, author: 'Kim', authorId: '13', trusted: true, url: '', at: new Date().toISOString(), ...more });
    await ticks();
  };
  return {
    dir,
    file,
    router,
    sent,
    posted,
    problems,
    write,
    ticks,
    o,
    inbox,
    letters: () => sent.map((s) => ({ window: s.window, letter: s.letter })),
    picked: () => file.read().pick as { chat: string } | undefined,
  };
}

const chat = (id: string, title: string, more: Partial<LiveChat> = {}): LiveChat => ({ id, title, agent: 'Claude', model: 'Opus 4.7', busy: false, waiting: false, ...more });

test('router: /sessions lists the chats of all windows, /use picks one, and then a message goes to its window', async (t) => {
  const windows = [
    windowOf('antiphon', { chats: [chat('c1', 'Fix the tests'), chat('c2', 'Docs', { busy: true })] }),
    windowOf('web', { app: 'Visual Studio Code - Insiders', chats: [chat('c3', 'Landing page')] }),
  ];
  const r = routing(t, windows);
  await r.write('/sessions');
  assert.equal(
    r.posted.at(-1),
    [
      'MacBook Pro: 3 open chats',
      '1. antiphon (VS Code) · Fix the tests · Claude, Opus 4.7 · idle',
      '2. antiphon (VS Code) · Docs · Claude, Opus 4.7 · busy',
      '3. web (Insiders) · Landing page · Claude, Opus 4.7 · idle',
      '',
      'Reply with a number to pick one.',
    ].join('\n'),
  );
  await r.write('/use 3');
  assert.equal(r.posted.at(-1), 'Now talking to [web · Landing page].');
  await r.write('make the button blue');
  assert.deepEqual(r.letters(), [{ window: 'web', letter: { kind: 'say', chat: 'c3', text: 'make the button blue', from: { on: 'telegram', channel: '13', person: '13' } } }]);
  assert.equal(r.picked()?.chat, 'c3', 'kept by id, so it survives a new list');
});

test('router: a busy chat takes a message after its turn, and the user is told', async (t) => {
  const r = routing(t, [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests', { busy: true })] })]);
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

test('router: a picked chat that was closed keeps the message and asks, also with only one other chat open', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests'), chat('c2', 'Docs')] })];
  const r = routing(t, windows);
  await r.write('/use 2');
  windows[0].chats.pop();
  await r.write('still there?');
  assert.equal(r.posted.at(-1), '“Docs” is closed. Who is this for?\n/sessions: pick a chat\n\nI’ll pass your message on once you pick.');
  assert.equal(r.sent.length, 0, 'never to another chat by itself');
  await r.write('/sessions');
  await r.write('1');
  assert.deepEqual(
    r.sent.map((x) => (x.letter as any).text),
    ['still there?'],
  );
  await r.write('/use off');
  await r.write('hello');
  assert.equal(r.sent.length, 1);
});

test('router: each message is handled once, also when the next window takes over', async (t) => {
  const r = routing(t, [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')] })]);
  await r.write('one');
  await r.ticks(2);
  assert.equal(r.sent.length, 1);
  r.file.change((l) => ({ ...l, cursor: undefined })); // lost
  await r.ticks(2);
  assert.equal(r.sent.length, 1, 'it was done already');
});

// ---- Several windows

const two = () => [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')], assistants: ['memory-keeper'] }), windowOf('web', { chats: [chat('c2', 'Docs'), chat('c3', 'Landing page')] })];
const texts = (r: ReturnType<typeof routing>) => r.sent.filter((x) => x.letter.kind === 'say').map((x) => [(x.letter as any).chat, (x.letter as any).text]);

test('several chats: the bot asks once who a message is for, keeps all that is written, and one number passes it on', async (t) => {
  const r = routing(t, two());
  await r.write('make the button blue');
  assert.deepEqual(r.posted, ['3 chats are open. Who is this for?\n/sessions: pick a chat\n/assistants: pick an assistant\n\nI’ll pass your message on once you pick.']);
  await r.write('and bigger');
  assert.equal(r.posted.length, 1, 'asked once');
  await r.write('/sessions');
  assert.match(r.posted.at(-1)!, /^MacBook Pro: 3 open chats\n1\. [\s\S]*Reply with a number to pick one\.$/);
  await r.write('3');
  assert.equal(r.posted.at(-1), 'Now talking to [web · Landing page]. Your messages go there.');
  assert.deepEqual(texts(r), [
    ['c3', 'make the button blue'],
    ['c3', 'and bigger'],
  ]);
  await r.write('2');
  assert.deepEqual(texts(r).at(-1), ['c3', '2'], 'the list was used, so now a number is a message, such as the answer to a question');
});

test('several chats: a number before any list shows the list, and a wrong one shows it again and picks nothing', async (t) => {
  const r = routing(t, two());
  await r.write('hello');
  await r.write('2');
  assert.match(r.posted.at(-1)!, /^MacBook Pro: 3 open chats/);
  await r.write('9');
  assert.equal(r.posted.at(-2), 'There is no chat 9 now.');
  assert.equal(r.sent.length, 0);
  await r.write('2');
  assert.deepEqual(texts(r), [['c2', 'hello']]);
  // The user wanted to leave this chat. What follows is not for it.
  await r.write('/use 9');
  await r.write('secret of the other project');
  assert.equal(r.sent.length, 1);
});

test('several chats: an assistant is picked the same way, and /with off goes back to the chat from before', async (t) => {
  const r = routing(t, two());
  await r.write('/use 2');
  await r.write('/assistants');
  assert.equal(r.posted.at(-1), 'Assistants\n1. memory-keeper\n\nReply with a number to talk to one. /with off goes back to the chat.');
  await r.write('1');
  await r.write('what did we decide?');
  assert.deepEqual(r.sent.at(-1)!.letter, { kind: 'ask', assistant: 'memory-keeper', text: 'what did we decide?', from: { on: 'telegram', channel: '13', person: '13' }, author: 'Kim' });
  await r.write('/with off');
  assert.equal(r.posted.at(-1), 'Back to [web · Docs].');
  await r.write('go on');
  assert.deepEqual(texts(r), [['c2', 'go on']]);
});

test('several chats: after an hour without a pick the message is dropped, and the bot says so', async (t) => {
  const r = routing(t, two());
  await r.write('make the button blue');
  r.o.now = Date.now() + 61 * 60_000;
  await r.ticks();
  assert.equal(r.posted.at(-1), 'Nobody was picked for an hour, so I dropped “make the button blue”. Write again when you like.');
  await r.write('/use 1');
  assert.equal(r.sent.length, 0);
});

test('one window: its only chat gets a message at once, without a chat one is opened, and two windows are never guessed between', async (t) => {
  const windows = [windowOf('antiphon')];
  const r = routing(t, windows);
  await r.write('hello');
  await r.write('and this');
  assert.deepEqual(
    r.sent.map((x) => x.letter.kind),
    ['new'],
  );
  windows[0].chats.push(chat('c1', 'New chat'));
  openedChat(r.file, '1-new', { window: 'antiphon', chat: 'c1', title: 'New chat', project: 'antiphon', folder: '/p/antiphon' });
  await r.ticks();
  assert.deepEqual(
    texts(r),
    [
      ['c1', 'hello'],
      ['c1', 'and this'],
    ],
    'in their order',
  );
  assert.deepEqual(r.posted, [], 'nothing to say about it');

  const both = routing(t, [windowOf('antiphon', { chats: [chat('c1', 'Fix')] }), windowOf('web')]);
  await both.write('hello');
  assert.match(both.posted.at(-1)!, /^1 chat is open\. Who is this for\?/);
});

test('/newchat: what is written next waits for the new chat, and never lands in the old one', async (t) => {
  const windows = two();
  const r = routing(t, windows);
  await r.write('/use 2');
  await r.write('/newchat');
  assert.deepEqual(r.letters().at(-1), { window: 'web', letter: { kind: 'new', from: FROM, asked: true } }, 'in the project of the chat');
  await r.write('start with the header');
  assert.equal(texts(r).length, 0, 'TLC found that it went to the old chat');
  windows[1].chats.push(chat('c9', 'New chat'));
  openedChat(r.file, '2', { window: 'web', chat: 'c9', title: 'New chat', project: 'web', folder: '/p/web' });
  await r.ticks();
  assert.deepEqual(texts(r), [['c9', 'start with the header']]);
  // A pick made meanwhile counts more than a chat that opens late.
  await r.write('/newchat');
  await r.write('/use 1');
  assert.deepEqual(openedChat(r.file, '4', { window: 'web', chat: 'c10', title: 'New chat', project: 'web', folder: '/p/web' }), { sent: 0, isPicked: false, isBehindAssistant: false });
  assert.equal(r.picked()?.chat, 'c1');
});

test('/newchat: only from a chat, so without one the bot lists them, and the message after that is not lost', async (t) => {
  const r = routing(t, two());
  await r.write('/newchat');
  assert.equal(r.sent.length, 0, 'never a guess between projects');
  assert.match(r.posted[0], /^\/newchat opens a chat in the project you talk to, and you are in no chat now\. Pick one first/);
  assert.match(r.posted[1], /^MacBook Pro: 3 open chats/);
  await r.write('3');
  await r.write('/newchat');
  assert.equal(r.sent.at(-1)!.window, 'web');
  await r.write('/newchat');
  assert.equal(r.posted.at(-1), 'A new chat is being opened already. What you write next goes there.');
  assert.equal(r.sent.length, 1);

  // A name could mean another project than the one it would open in.
  await r.write('/use 1');
  await r.write('/newchat web');
  assert.match(r.posted.at(-1)!, /^\/newchat takes no name/);
  assert.equal(r.sent.length, 1);

  // The only chat there is counts, though nobody picked it. An assistant is no chat, so the chat from before counts.
  const one = routing(t, two().slice(0, 1));
  await one.write('/newchat');
  assert.equal(one.sent.at(-1)!.window, 'antiphon');
  const early = routing(t, two().slice(0, 1), { alone: 15_000 });
  await early.write('/newchat');
  assert.equal(early.sent.length, 0, 'other windows may still be opening');
  const helped = routing(t, two());
  await helped.write('/use 2');
  await helped.write('/with memory-keeper');
  await helped.write('/newchat');
  assert.equal(helped.sent.at(-1)!.window, 'web');
});

test('/newchat: a chat whose window reloads or was closed', async (t) => {
  const windows = two();
  const r = routing(t, windows);
  await r.write('/use 2');
  const [web] = windows.splice(1);
  await r.write('/newchat');
  assert.equal(r.posted.at(-1), 'The window of your chat is just being reloaded. Write /newchat again in a moment.');
  await r.ticks(6);
  await r.write('/newchat');
  assert.match(r.posted.at(-2)!, /you are in no chat now/);
  windows.push({ ...web, chats: web.chats.slice(1) });
  await r.write('/newchat');
  assert.match(r.posted.at(-2)!, /you are in no chat now/, 'that chat was closed');
  assert.equal(r.sent.length, 0);
});

test('/new: says its new name and changes nothing, and is never sent to the agent', async (t) => {
  const r = routing(t, two());
  await r.write('/use 2');
  for (const text of ['/new', '/new web', '/new page for the shop']) {
    await r.write(text);
    assert.equal(r.posted.at(-1), '/new is called /newchat now, without a name: it opens a chat in the project you talk to. /newcode shop makes or opens a project.');
  }
  assert.deepEqual([r.sent.length, r.picked()?.chat], [0, 'c2']);

  const slack = routing(t, two(), { on: 'slack' });
  await slack.write('use 2', {});
  await slack.write('new web');
  assert.match(slack.posted.at(-1)!, /^new is called newchat now, .* newcode shop makes/);
  await slack.write('new header');
  assert.deepEqual(texts(slack), [['c2', 'new header']], 'words, as no project has that name');
});

test('/newcode: one window gets it, the one that was used last, and what is written next waits for the new project', async (t) => {
  const windows = two();
  Object.assign(windows[0], { used: 9 });
  windows.push(windowOf('old', { used: 99, opens: undefined }));
  const r = routing(t, windows);
  await r.write('/use 2');
  await r.write('/newcode shop');
  assert.deepEqual(r.letters(), [{ window: 'antiphon', letter: { kind: 'newcode', project: 'shop', from: FROM } }], 'not the one that was not reloaded after the update');
  await r.write('make a page');
  // Its window made the folder and saw the new window, which opens the chat.
  assert.equal(takeLetters(r.file, 'antiphon').length, 1);
  windows.push(windowOf('shop', { chats: [chat('s0', 'Side')] }));
  passOn(r.file, '2', 'antiphon', { window: 'shop', letter: { kind: 'new', from: FROM, asked: true } });
  await r.ticks(3);
  assert.equal(texts(r).length, 0, 'also not into the chat that a new window has anyway');
  assert.equal(takeLetters(r.file, 'shop').length, 1);
  windows.at(-1)!.chats.push(chat('s1', 'New chat'));
  openedChat(r.file, '2', { window: 'shop', chat: 's1', title: 'New chat', project: 'shop', folder: '/p/shop' });
  await r.ticks();
  assert.deepEqual(texts(r), [['s1', 'make a page']]);
});

test('/newcode: a message goes to the project it was written for, whatever is opened or picked after it', async (t) => {
  const windows = two();
  const r = routing(t, windows);
  await r.write('/newcode shop'); // 1
  await r.write('build a shop page');
  await r.write('/newcode blog'); // 3
  await r.write('build a blog');
  await r.write('/use 2');
  assert.equal(r.posted.at(-1), 'Now talking to [web · Docs].', 'nothing goes there but what comes next');
  await r.write('fix the docs');
  assert.deepEqual(texts(r), [['c2', 'fix the docs']]);
  const chatOf = (project: string) => ({ window: project, chat: `${project}-c`, title: 'New chat', project, folder: `/p/${project}` });
  for (const project of ['blog', 'shop']) windows.push(windowOf(project, { chats: [chat(`${project}-c`, 'New chat')] }));
  assert.deepEqual(openedChat(r.file, '3', chatOf('blog')), { sent: 1, isPicked: false, isBehindAssistant: false });
  assert.deepEqual(openedChat(r.file, '1', chatOf('shop')), { sent: 1, isPicked: false, isBehindAssistant: false });
  await r.ticks(2);
  assert.deepEqual(texts(r), [
    ['c2', 'fix the docs'],
    ['blog-c', 'build a blog'],
    ['shop-c', 'build a shop page'],
  ]);
  assert.deepEqual([r.picked()?.chat, r.file.read().kept], ['c2', []]);
  assert.equal(openedChat(r.file, '1', chatOf('shop')), undefined, 'nobody waits for it any more');
});

test('/newcode: if one of two can’t be opened, its message goes nowhere else, and the user is told', async (t) => {
  const r = routing(t, two());
  await r.write('/newcode shop'); // 1
  await r.write('build a shop page');
  await r.write('/newcode blog'); // 3
  await r.write('build a blog');
  endLetters(r.file, ['1']);
  await r.ticks();
  assert.equal(r.posted.at(-1), '“build a shop page” didn’t arrive: the chat it was for could not be opened. Write it again where you want it.');
  assert.deepEqual(
    r.file.read().kept.map((k) => k.text),
    ['build a blog'],
  );
  // The one that is picked: its message waits for another pick, as nothing else was chosen.
  endLetters(r.file, ['3']);
  await r.ticks();
  assert.match(r.posted.at(-1)!, /Who is this for\?/);
  await r.write('/use 1');
  assert.deepEqual(texts(r), [['c1', 'build a blog']]);

  // An assistant doesn't get it either, whether the opening fails or its window closes.
  for (const closes of [false, true]) {
    const windows = two();
    const w = routing(t, windows);
    await w.write('/newcode shop');
    await w.write('build a shop page');
    await w.write('/with memory-keeper');
    assert.equal(w.posted.at(-1), 'Now talking to memory-keeper of antiphon. /with off stops that.');
    await w.write('/newchat');
    assert.equal(w.posted.at(-1), 'A new chat is being opened already. You talk to memory-keeper now, and /with off goes to the chat.');
    if (closes) windows.shift();
    else endLetters(w.file, ['1']);
    await w.ticks(6);
    assert.match(w.posted.at(-1)!, /^“build a shop page” didn’t arrive/);
    assert.equal(w.sent.filter((x) => x.letter.kind === 'ask').length, 0);
  }
});

test('/newcode: the bot says where a message goes that waited for a pick, and twice the same name is one wish', async (t) => {
  const r = routing(t, two());
  await r.write('make a page');
  await r.write('/newcode shop'); // 2
  assert.equal(r.posted.at(-1), 'Your message goes to shop once it is open.');
  await r.write('/use 1');
  await r.write('/newcode Shop');
  assert.equal(r.posted.at(-1), 'Shop is being opened already. What you write next goes there.');
  await r.write('and a cart');
  assert.equal(r.sent.length, 1, 'no second window');
  openedChat(r.file, '2', { window: 'web', chat: 'c3', title: 'New chat', project: 'shop', folder: '/p/shop' });
  await r.ticks();
  assert.deepEqual(texts(r), [
    ['c3', 'make a page'],
    ['c3', 'and a cart'],
  ]);
});

test('/newcode: a name that could lead elsewhere is refused before any window gets it, and nothing goes to the old chat', async (t) => {
  const r = routing(t, two());
  for (const name of ['', '..', '.', '../x', '/etc', 'a/b', 'a\\b', '~', '.ssh', '-rf', 'my shop', 'x\ny', '商店', 'a'.repeat(101), 'x.code-workspace']) {
    await r.write('/use 1');
    await r.write(`/newcode ${name}`);
    assert.match(
      r.posted.at(-1)!,
      /It begins with a letter or a digit, and has only letters, digits, dots, dashes and underscores, no spaces, such as \/newcode my-shop\. No chat is picked now, so what you write next doesn’t go to the one from before\.$/,
      name,
    );
    assert.equal(r.file.read().pick, undefined);
  }
  assert.equal(r.sent.length, 0);
  await r.write('/newcode ..');
  assert.match(r.posted.at(-1)!, /my-shop\.$/, 'nothing was picked, so nothing is said about it');

  const slack = routing(t, two(), { on: 'slack' });
  await slack.write('use 1');
  await slack.write('newcode my shop');
  assert.match(slack.posted.at(-1)!, /^“my shop” can’t be the name of a project\. .* such as newcode my-shop\./);
  assert.equal(slack.sent.length, 0);
});

test('/newcode: when the window that opens the project closes, the user is told and asked', async (t) => {
  const windows = two();
  const r = routing(t, windows);
  await r.write('/newcode shop');
  await r.write('make a page');
  takeLetters(r.file, 'antiphon');
  windows.shift();
  await r.ticks(6);
  assert.match(r.posted.at(-1)!, /^I don’t know if shop was opened: its window was closed or reloaded meanwhile\. Write \/newcode shop again\. Who is this for\?/);
  assert.deepEqual([r.file.read().letters.length, r.file.read().kept.length], [0, 1]);
  // Too late: the user has heard that it failed.
  passOn(r.file, '1', 'antiphon', { window: 'web', letter: { kind: 'new', from: FROM } });
  assert.equal(r.file.read().letters.length, 0);
  // Nor may a window pass on what another one has, or what it hasn't taken yet.
  await r.write('/newcode shop');
  const before = r.file.read().letters;
  for (const by of ['antiphon', 'web']) passOn(r.file, '3', by, { window: 'x', letter: { kind: 'new', from: FROM } });
  assert.deepEqual(r.file.read().letters, before);
  takeLetters(r.file, 'web');
  passOn(r.file, '3', 'antiphon', { window: 'x', letter: { kind: 'new', from: FROM } });
  assert.equal(r.file.read().letters[0].window, 'web');
});

test('reload: a message waits for the window, then goes to the same conversation, wherever it is open', async (t) => {
  const windows = two();
  Object.assign(windows[1].chats[0], { session: 's-docs', agentId: 'claude' });
  const r = routing(t, windows);
  await r.write('/use 2');
  const [web] = windows.splice(1);
  await r.write('go on');
  assert.equal(r.sent.length + r.posted.length, 1, 'only the pick was answered: a reload takes a few seconds');
  windows.push({ ...web, id: 'web2', chats: [{ ...web.chats[0], id: 'd1' }] });
  await r.ticks();
  assert.deepEqual(
    r.sent.map((x) => [x.window, (x.letter as any).chat]),
    [['web2', 'd1']],
  );

  // Closed for good, but the project is open in another window: the conversation is opened there.
  windows.splice(1, 1, { ...web, id: 'web3', chats: [] });
  await r.write('one more');
  await r.ticks(6);
  assert.deepEqual([r.sent.at(-1)!.window, (r.sent.at(-1)!.letter as any).reopen], ['web3', { agent: 'claude', session: 's-docs', title: 'Docs' }]);

  // The project is closed everywhere: another project never gets it.
  windows.splice(1, 1);
  const n = r.sent.length;
  await r.write('and this');
  await r.ticks(6);
  assert.equal(r.sent.length, n);
  assert.match(r.posted.at(-1)!, /^“Docs” is closed\. Who is this for\?/);
});

test('a window that closes: a message it had not taken did not arrive, one it had taken may be half done, and both are told once', async (t) => {
  const windows = two();
  const r = routing(t, windows, { take: false });
  await r.write('/use 2');
  await r.write('first');
  r.file.change((l) => ({ ...l, letters: l.letters.map((s) => ({ ...s, state: 'taken' as const })) }));
  await r.write('second');
  windows.pop();
  await r.ticks(8);
  assert.deepEqual(r.posted.slice(1), [
    'The window of that chat was closed or reloaded before I could post an answer to “first”. Look at what is done before you write it again.',
    '“second” didn’t arrive: its window was closed or reloaded. Write it again.',
  ]);
  assert.equal(r.file.read().letters.length, 0);
});

test('a notice that can’t be posted now is posted later, once, and the commands go on', async (t) => {
  const r = routing(t, two());
  r.o.offline = true;
  await r.write('hello');
  assert.deepEqual([r.posted.length, r.problems.length > 0], [0, true]);
  r.o.offline = false;
  await r.ticks(3);
  assert.equal(r.posted.length, 1);
});

test('Slack and Discord: the same words without the slash, also in what the bot says', async (t) => {
  const r = routing(t, two(), { on: 'slack' });
  await r.write('hello');
  assert.equal(r.posted[0], '3 chats are open. Who is this for?\nsessions: pick a chat\nassistants: pick an assistant\n\nI’ll pass your message on once you pick.');
  await r.write('sessions');
  await r.write('2');
  assert.deepEqual(texts(r), [['c2', 'hello']]);
});

test('/status is answered without a pick, and /screenshot goes to the window of the chat, a project, or the last one used', async (t) => {
  const windows = two();
  windows[0].used = 7;
  const r = routing(t, windows);
  await r.write('/status');
  assert.equal(r.posted.at(-1), '1 working');
  await r.write('/screenshot');
  assert.deepEqual(r.sent.at(-1), { window: 'antiphon', letter: { kind: 'screenshot', from: { on: 'telegram', channel: '13', person: '13' } }, id: '2' });
  await r.write('/use 2');
  await r.write('/screenshot');
  assert.equal(r.sent.at(-1)!.window, 'web');
  await r.write('/screenshot antiphon');
  assert.equal(r.sent.at(-1)!.window, 'antiphon');
});

/**
 * What docs/tla/RemoteChat.tla says, but with the real code: three windows that route and take at the same time, close,
 * reload, fail to open a chat and close chats at any moment, a few hundred times. A new chat has no lasting id until
 * something was said in it. Each message is typed in at most once, only into the chat
 * that was picked last, in order, and in the end the user heard about every one.
 */
test('storm: whatever closes when, no message is lost without a word, doubled, or in the wrong chat', async (t) => {
  let seed = 2;
  const random = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), Math.floor((seed / 0x7fffffff) * n));
  for (let round = 0; round < 60; round++) {
    const file = new LedgerFile(tmp(t));
    const inbox: Message[] = [];
    const heard: string[] = [];
    const typed = new Map<string, string[]>();
    /** Which conversation a chat without a lasting id will have. */
    const opened = new Map<string, string>();
    let gen = 0;
    let isCalm = false;
    /** One place for a window, which can be closed and opened again. A chat stays the same by its conversation. */
    const open = (project: string, chats = [chat('', 'Chat', { session: `${project}-1`, agentId: 'claude' })]) => {
      const id = `${project}-w${++gen}`;
      const w = windowOf(id, { project, folder: `/p/${project}`, chats: chats.map((c, i) => ({ ...c, id: `${id}-${i}` })) });
      const c: { w: LiveWindow; closed: boolean; hand: { id: string; text: string; session: string; typed: boolean }[]; making: { id: string; project: string }[]; router: RemoteRouter } = {
        w,
        closed: false,
        hand: [],
        making: [],
        router: undefined as any,
      };
      c.router = new RemoteRouter(
        file,
        {
          place: () => PLACE,
          messenger: async () => {
            // It can close whenever it waits for the messenger, and then nothing of it goes on.
            const gone = async () => (await Promise.resolve(), c.closed ? new Promise<never>(() => {}) : undefined);
            return {
              read: async (_c, { cursor }) => (await gone(), { messages: inbox.filter((m) => Number(m.id) > Number(cursor ?? 0)), cursor: inbox.at(-1)?.id ?? cursor }),
              post: async (_c, text) => (await gone(), heard.push(text), await gone(), 'x'),
              postPicture: async () => {},
            };
          },
          windows: () => cells.filter((x) => !x.closed).map((x) => x.w),
          mac: 'M',
          status: async () => ({ text: '' }),
          problem: (text) => assert.fail(text),
        },
        0,
      );
      return c;
    };
    const cells: ReturnType<typeof open>[] = [];
    cells.push(open('a'), open('b'), open('a', []));
    const desk = (c: (typeof cells)[number]) => {
      for (const l of takeLetters(file, c.w.id)) {
        if (l.letter.kind === 'new') {
          if (!random(4)) {
            endLetters(file, [l.id]);
            continue;
          }
          const it = chat(`${c.w.id}-n${l.id}`, 'New chat', { agentId: 'claude' });
          opened.set(it.id, `${c.w.project}-new${l.id}`);
          c.w.chats.push(it);
          openedChat(file, l.id, { window: c.w.id, chat: it.id, title: it.title, project: c.w.project, folder: c.w.folder });
        } else if (l.letter.kind === 'say') {
          const say = l.letter;
          let at = c.w.chats.find((x) => x.id === say.chat || (say.reopen && x.session === say.reopen.session));
          if (!at && say.reopen) c.w.chats.push((at = chat(`${c.w.id}-r${l.id}`, 'Chat', { session: say.reopen.session, agentId: 'claude' })));
          if (at) c.hand.push({ id: l.id, text: say.text, session: at.session ?? opened.get(at.id)!, typed: false });
          else (heard.push(`closed: “${say.text}”`), endLetters(file, [l.id]));
        } else if (l.letter.kind === 'newcode') c.making.push({ id: l.id, project: l.letter.project });
      }
      // The window of the project is there, or it never came.
      const made = isCalm || !random(3) ? c.making.shift() : undefined;
      if (made) {
        const there = cells.find((x) => !x.closed && x.w.project === made.project);
        if (there && random(5)) passOn(file, made.id, c.w.id, { window: there.w.id, letter: { kind: 'new', from: FROM, asked: true } });
        else endLetters(file, [made.id]);
      }
      const [first] = c.hand;
      if (!first) return;
      const at = c.w.chats.find((x) => (x.session ?? opened.get(x.id)) === first.session);
      if (!first.typed) {
        typed.set(first.session, [...(typed.get(first.session) ?? []), first.text]);
        if (at) at.session = first.session;
        return void (first.typed = true);
      }
      heard.push(`answer: “${first.text}”`);
      endLetters(file, [first.id], undefined, at && { window: c.w.id, chat: at.id, title: at.title, project: c.w.project, folder: c.w.folder, session: at.session, agent: 'claude' });
      c.hand.shift();
    };
    /** By message, which conversations it may go to. */
    const script: { text: string; pick?: string }[] = [];
    const act = () => {
      const there = cells.map((c, i) => ({ c, i })).filter(({ c }) => !c.closed);
      const { c, i } = there[random(there.length)];
      switch (random(12)) {
        case 0:
          if (script.length < 6) {
            const project = random(2) ? 'a' : 'b';
            script.push(random(3) ? { text: `/newcode ${project}`, pick: `${project}-new${inbox.length + 1}` } : { text: '/newchat', pick: 'any' });
          }
          break;
        case 1:
          if (script.length < 6) script.push({ text: `/use ${1 + random(3)}`, pick: 'any' });
          break;
        case 2:
        case 3:
          if (script.length < 6) script.push({ text: `m${script.length}` });
          break;
        case 4:
          if (gen < 7) ((c.closed = true), (cells[i] = open(c.w.project, random(2) ? c.w.chats.filter((x) => x.session) : [])));
          break;
        case 5:
          if (!random(3)) c.w.chats.pop();
          break;
        case 6:
        case 7:
        case 8:
          desk(c);
          break;
        default:
          void c.router.tick();
      }
      while (inbox.length < script.length)
        inbox.push({ id: String(inbox.length + 1), text: script[inbox.length].text, author: 'Kim', authorId: '13', trusted: true, url: '', at: new Date().toISOString() });
    };
    for (let step = 0; step < 60; step++) {
      act();
      for (let k = random(4); k > 0; k--) await Promise.resolve();
    }
    // Then nothing goes wrong any more, and a pick at the end frees what is still kept.
    const calm = async () => {
      isCalm = true;
      for (let i = 0; i < 14; i++) for (const c of cells) if (!c.closed) (await c.router.tick(), desk(c), await tick(0));
    };
    await calm();
    const all = [...typed].flatMap(([session, list]) => list.map((text) => ({ session, text })));
    const l = file.read();
    for (const [i, { text }] of script.entries()) {
      if (text.startsWith('/')) continue;
      const where = all.filter((x) => x.text === text);
      assert.ok(where.length <= 1, `round ${round}: ${text} was typed in ${where.length} times`);
      const kept = l.kept.some((k) => k.text === text);
      assert.ok(kept || heard.some((h) => h.includes(`“${text}”`)), `round ${round}: nobody heard about ${text}`);
      // After /newcode, only into the chat that was opened for it, whatever was picked since. If none was opened, the
      // user was asked, and picked another one.
      const before = script
        .slice(0, i)
        .filter((x) => x.pick)
        .at(-1)?.pick;
      const later = script.slice(i).some((x) => x.pick);
      if (!where.length || !before || before === 'any') continue;
      const { session } = where[0];
      const wasOpened = [...opened.values()].includes(before);
      // The same name again while the first one is still being opened is one wish.
      const isSameProject = session.startsWith(before.slice(0, before.indexOf('-new') + 4));
      if (wasOpened || !later) assert.ok(session === before || (!wasOpened && isSameProject), `round ${round}: ${text} was for ${before} and went to ${session}`);
    }
    for (const [, list] of typed) assert.deepEqual(list, [...list].sort(), `round ${round}: in order`);
    assert.deepEqual([l.letters, l.tells, isOpening(l.pick)], [[], [], false], `round ${round}: nothing is left behind`);
  }
});

test('a new chat is found again after a reload, as the pick learns its lasting id', async (t) => {
  const windows = [windowOf('web', { chats: [chat('c8', 'Side')] })];
  const r = routing(t, windows);
  await r.write('/newchat');
  windows.push(windowOf('shop', { chats: [chat('s1', 'Cart')] }));
  windows[0].chats.shift();
  windows[0].chats.push(chat('c9', 'New chat'));
  openedChat(r.file, '1', { window: 'web', chat: 'c9', title: 'New chat', project: 'web', folder: '/p/web' });
  await r.write('start with the header');
  Object.assign(windows[0].chats[0], { session: 's9', agentId: 'claude', title: 'The header' });
  await r.ticks();
  windows[0] = { ...windows[0], id: 'web2', chats: [{ ...windows[0].chats[0], id: 'd1' }] };
  await r.write('and the footer');
  assert.deepEqual(r.sent.at(-1), { window: 'web2', letter: { kind: 'say', chat: 'd1', text: 'and the footer', from: FROM }, id: '3' });
  assert.ok(!r.posted.some((x) => /is closed/.test(x)));

  // The window that has the chat tells it with its answer, so a reload between two looks of the router changes nothing.
  const file = new LedgerFile(tmp(t));
  const pick = { window: 'w', chat: 'c', title: 'New chat', project: 'web', folder: '/p/web' };
  file.change((l) => ({ ...l, pick, letters: [{ id: '1', window: 'w', letter: { kind: 'say', chat: 'c', text: 'x', from: FROM }, state: 'taken', at: 0 }] }));
  endLetters(file, ['1'], undefined, { ...pick, session: 's' });
  assert.deepEqual([(file.read().pick as any).session, file.read().letters], ['s', []]);
  endLetters(file, [], undefined, { ...pick, chat: 'other', session: 'z' });
  assert.equal((file.read().pick as any).session, 's', 'another chat says nothing about it');
});

test('a chat that can’t be opened: what waits for it is not held forever, the user is asked', async (t) => {
  const r = routing(t, two());
  await r.write('/newcode web');
  await r.write('start with the header');
  assert.equal(r.posted.length, 0);
  endLetters(r.file, ['1']);
  await r.ticks();
  assert.match(r.posted.at(-1)!, /Who is this for\?/);
  await r.write('/use 2');
  assert.deepEqual(texts(r), [['c2', 'start with the header']]);
});

test('after a restart the only window there is waits for the others before it takes a message', async (t) => {
  const windows = two().slice(0, 1);
  const r = routing(t, windows, { alone: 15_000 });
  r.o.now = Date.now();
  await r.write('deploy it');
  assert.deepEqual([r.sent.length, r.posted.length], [0, 0]);
  r.o.now += 6000;
  windows.push(two()[1]);
  await r.ticks();
  assert.equal(r.sent.length, 0, 'the message may be for the other project');
  assert.match(r.posted[0], /^3 chats are open\. Who is this for\?/);

  const alone = routing(t, two().slice(0, 1), { alone: 15_000 });
  alone.o.now = Date.now();
  await alone.write('deploy it');
  await alone.write('and tell me');
  alone.o.now += 15_000;
  await alone.ticks();
  assert.deepEqual(
    [texts(alone), alone.posted],
    [
      [
        ['c1', 'deploy it'],
        ['c1', 'and tell me'],
      ],
      [],
    ],
    'nobody else came',
  );
});

test('stopped and started again: what was written in between is not for the agent', async (t) => {
  const r = routing(t, [windowOf('web', { chats: [chat('c1', 'Docs')] })]);
  const at = Date.now();
  r.o.since = at - 50_000;
  await r.write('one', { at: new Date(at - 40_000).toISOString() });
  r.o.off = true;
  await r.write('private words', { at: new Date(at - 30_000).toISOString() });
  r.o.off = false;
  r.o.since = at - 20_000;
  await r.write('two', { at: new Date(at - 10_000).toISOString() });
  assert.deepEqual(texts(r), [
    ['c1', 'one'],
    ['c1', 'two'],
  ]);

  const store = new RemotePlace(path.join(tmp(t), 'chat.json'));
  store.write(PLACE);
  const { since } = store;
  assert.ok(since! >= at);
  store.write({ ...PLACE, name: 'Kim again' });
  assert.equal(store.since, since, 'the same chat goes on');
  store.allowScreenshots(true);
  store.write(undefined);
  store.write(PLACE);
  assert.equal(store.screenshots, false, 'however it was stopped, screenshots have to be allowed anew');
});

test('a window that was not reloaded after the update gets no messages, doesn’t read them, and is named', async (t) => {
  const windows = [...two().slice(0, 1), windowOf('old', { chats: [chat('o1', 'Old')], remote: undefined })];
  const r = routing(t, windows);
  await r.write('hello');
  assert.match(r.posted[0], /^1 chat is open\. [\s\S]*A VS Code window still runs an older Antiphon, so its chats are not here\. Reload it on the Mac\.$/);
  await r.write('/sessions');
  assert.match(r.posted.at(-1)!, /: 1 open chat\n1\. antiphon/);

  // It looks for the remote chat where it was before, which is empty from now on.
  const dir = tmp(t);
  const [old, file] = [path.join(dir, 'place.json'), path.join(dir, 'chat.json')];
  fs.writeFileSync(old, JSON.stringify(PLACE));
  const store = new RemotePlace(file, old);
  assert.deepEqual([store.read(), fs.existsSync(old), store.since! > 0], [PLACE, false, true]);
  assert.deepEqual(new RemotePlace(file, old).read(), PLACE, 'and all new windows find it');
});

test('another chat is picked while one waits for an answer: the user is told how to answer it still', async (t) => {
  const windows = two();
  const r = routing(t, windows);
  await r.write('/use 1');
  windows[0].asks = [{ on: 'telegram', channel: '13', label: '[antiphon · Fix the tests]', ts: '500', chat: 'c1' }];
  await r.write('/use 2');
  assert.deepEqual(r.posted.slice(-2), ['Now talking to [web · Docs].', '[antiphon · Fix the tests] still waits for an answer. Reply to its question to give it.']);
  await r.write('/use 3');
  assert.equal(r.posted.at(-1), 'Now talking to [web · Landing page].', 'said once');
});

test('router: /newchat, /waiting, /assistants, /ask and /with go to the right project', async (t) => {
  const windows = [
    windowOf('antiphon', {
      chats: [chat('c1', 'Fix the tests')],
      assistants: ['workflow-admin', 'memory-keeper'],
      asks: [{ on: 'telegram', channel: '13', label: '[antiphon · /fix: Login · 1a2b3c4d]', tag: '1a2b3c4d', ts: '3' }],
    }),
    windowOf('web', { assistants: ['workflow-admin'] }),
  ];
  const r = routing(t, windows);
  await r.write('/use 1');
  await r.write('/newchat');
  assert.deepEqual(r.letters().at(-1), { window: 'antiphon', letter: { kind: 'new', from: { on: 'telegram', channel: '13', person: '13' }, asked: true } });
  await r.write('/waiting');
  assert.match(r.posted.at(-1)!, /^MacBook Pro: 1 waiting for you\n- \[antiphon · \/fix: Login · 1a2b3c4d\]/);
  await r.write('/assistants');
  assert.equal(r.posted.at(-1)!.split('\n').slice(0, 4).join('\n'), 'Assistants\n1. workflow-admin (antiphon)\n2. memory-keeper (antiphon)\n3. workflow-admin (web)');
  await r.write('/ask workflow-admin how are my runs?');
  assert.match(r.posted.at(-1)!, /is in more than one project: antiphon, web/, 'it asks which project');
  await r.write('/use 1');
  await r.write('/ask workflow-admin how are my runs?');
  assert.deepEqual(
    r.letters().at(-1),
    { window: 'antiphon', letter: { kind: 'ask', assistant: 'workflow-admin', text: 'how are my runs?', from: { on: 'telegram', channel: '13', person: '13' }, author: 'you' } },
    'the picked chat’s project',
  );
  await r.write('/with memory-keeper');
  await r.write('what did we decide?');
  assert.equal((r.sent.at(-1)!.letter as any).assistant, 'memory-keeper');
  await r.write('/with off');
  await r.write('back to work');
  assert.equal(r.sent.at(-1)!.letter.kind, 'say');
});

test('router: /resume goes to the window that knows the run, and /run to the window with the schedule', async (t) => {
  const windows = [
    windowOf('antiphon', {
      runs: [{ id: '1a2b3c4d-x', workflow: '/fix', title: 'Login', state: 'failed', agent: 'claude' }],
      schedules: [{ id: 's1', name: 'Morning report', next: Date.parse('2026-12-27T08:00:00Z') }],
    }),
    windowOf('web', { runs: [{ id: '1a2b9999-y', workflow: '/fix', title: 'Page', state: 'suspended', agent: 'codex' }] }),
  ];
  const r = routing(t, windows);
  await r.write('/resume 1a2b');
  assert.match(r.posted.at(-1)!, /more than one run/);
  await r.write('/resume 1a2b3 codex');
  assert.deepEqual(r.letters().at(-1), { window: 'antiphon', letter: { kind: 'resume', run: '1a2b3c4d-x', with: 'codex', from: { on: 'telegram', channel: '13', person: '13' } } });
  await r.write('/resume ffff');
  assert.match(r.posted.at(-1)!, /No open window knows a run that starts with ffff/);
  await r.write('/schedules');
  assert.match(r.posted.at(-1)!, /^Schedules:\n- antiphon: Morning report, next /);
  await r.write('/run morning report');
  assert.deepEqual(r.sent.at(-1)!.letter, { kind: 'schedule', schedule: 's1', from: { on: 'telegram', channel: '13', person: '13' } });
});

test('router: two apps with one project share its schedules, which are listed once and started in the one used last', async (t) => {
  const schedules = [{ id: 's1', name: 'Morning report' }];
  const windows = [windowOf('antiphon', { schedules, used: 1 }), windowOf('other', { project: 'antiphon', schedules, used: 2 })];
  const r = routing(t, windows);
  await r.write('/schedules');
  assert.equal(r.posted.at(-1)!.split('Morning report').length, 2);
  await r.write('/run morning report');
  assert.deepEqual([r.letters().at(-1)!.window, r.letters().at(-1)!.letter.kind], ['other', 'schedule']);
  windows[1].schedules = [{ id: 's2', name: 'Morning report' }];
  await r.write('/run morning report');
  assert.match(r.posted.at(-1)!, /More than one project has a schedule named/);
  for (const w of windows) Object.assign(w, { schedules: [], schedulesWrong: 'the file is damaged' });
  await r.write('/schedules');
  assert.equal(r.posted.at(-1), 'antiphon: the file is damaged');
});

test('router: a command for another bot is left to it, and a spoken message is never a command', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')] })];
  const r = routing(t, windows);
  await r.write('/sessions@home_bot');
  assert.equal(r.posted.length, 0);
  await r.write('/use 1');
  await r.write('/sessions', { spoken: true });
  assert.deepEqual(r.sent.at(-1)!.letter, { kind: 'say', chat: 'c1', text: '/sessions', from: { on: 'telegram', channel: '13', person: '13' }, spoken: true }, 'it goes to the chat as words');
  await r.write('/use@home_bot 1');
  assert.equal(r.picked(), undefined, 'the other Mac took the pick, so this one drops its own');
  await r.write('/help');
  assert.match(r.posted.at(-1)!, /^What you can write here/);
});

test('the remote place is kept for all installs, and only a valid one', (t) => {
  const file = path.join(tmp(t), 'remote.json');
  const store = new RemotePlace(file);
  store.write(PLACE);
  assert.deepEqual(store.read(), PLACE);
  store.write({ ...PLACE, channel: 'not a chat' });
  assert.equal(store.read(), undefined);
});

test('screenshots are off until they are allowed, and only for that chat', (t) => {
  const store = new RemotePlace(path.join(tmp(t), 'remote.json'));
  store.allowScreenshots(true);
  store.write(PLACE);
  assert.equal(store.screenshots, false, 'there was no chat to allow it for');
  store.allowScreenshots(true);
  assert.equal(store.screenshots, true);
  store.write({ ...PLACE, channel: '-77' });
  assert.equal(store.screenshots, false, 'another chat has other readers');
  store.write(PLACE);
  store.allowScreenshots(false);
  assert.equal(store.screenshots, false);
});

test('the page starts the chat only once the bot could write there', async (t) => {
  const store = new RemotePlace(path.join(tmp(t), 'remote.json'));
  const off: unknown[] = [];
  const posted: string[] = [];
  let problem: Error | undefined = new Error('not_in_channel');
  let access = false;
  const api = {
    post: async (_: string, text: string) => {
      if (problem) throw problem;
      posted.push(text);
      return '1';
    },
  };
  const ctx = {
    remote: () => store,
    changed: () => {},
    inbox: () => ({ setActive: (...p: unknown[]) => off.push(p) }),
    messengers: { telegram: { api: async () => api }, slack: { api: async () => api } },
  } as unknown as HubContext;
  const h = remoteHandlers(ctx, async () => access);
  assert.deepEqual(await h['remote.read'](), { screenshots: false });
  await assert.rejects(async () => h['remote.start']({ place: { ...PLACE, person: '' }, off: [] }), /choose your chat/);
  await assert.rejects(async () => h['remote.start']({ place: PLACE, off: ['old'] }), /not_in_channel/);
  assert.deepEqual([store.read(), off], [undefined, []], 'nothing changed');
  problem = undefined;
  await h['remote.start']({ place: PLACE, off: ['old'] });
  assert.deepEqual([store.read(), off], [PLACE, [['old', false]]]);
  assert.match(posted[0], /^Hi! .*\n\/status/);
  await h['remote.start']({ place: { ...PLACE, on: 'slack', channel: 'C1', person: 'U1' }, off: [] });
  assert.doesNotMatch(posted[1], /\/status/);
  assert.equal(await h['remote.allowScreenshots']({ on: true }), false, 'macOS has to allow it too');
  access = true;
  assert.equal(await h['remote.allowScreenshots']({ on: true }), true);
  assert.equal((await h['remote.read']()).screenshots, true);
  await h['remote.stop']();
  assert.deepEqual(await h['remote.read'](), { screenshots: false });
});

// ---- The window's side

class FakeChat extends EventEmitter {
  busy = false;
  waitingForAnswer = false;
  title: string | undefined;
  savedSessionId: string | undefined;
  openAsk: AskView | undefined;
  answers: (string | undefined)[] = [];
  answerQuestion(_id: number, answer: string | undefined) {
    this.answers.push(answer);
    this.openAsk = undefined;
    this.waitingForAnswer = false;
  }
  sent: string[] = [];
  agent = { id: 'claude' };
  workingDir = '/p/antiphon';
  async sendText(text: string) {
    this.emit('user', text);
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
  const o = {
    unconnected: false,
    noNew: '',
    asking: undefined as Promise<void> | undefined,
    outside: [] as boolean[],
    noProject: '',
    exists: false,
    opened: [] as string[],
    opens: true,
    stuck: false,
    off: false,
    there: undefined as string | undefined,
  };
  let n = 0;
  const c = new FakeChat();
  const posts: string[] = [];
  const key = {};
  const ledger = new LedgerFile(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-')));
  const deskChat: DeskChat = { key, title: 'Fix the tests', agent: 'Claude', model: 'Opus', opened: c as any, open: () => c as any, usedOutside: (is) => void o.outside.push(is) };
  const d = new RemoteDesk({
    project: 'antiphon',
    window: 'w1',
    chats: () => [deskChat],
    newChat: () => {
      if (o.noNew) throw new Error(o.noNew);
      return { key: {}, title: 'New chat', agent: 'Claude', model: '', open: () => c as any };
    },
    messenger: async () => {
      if (o.unconnected) throw new Error('not connected');
      return { post: async (_ch, text) => (posts.push(text), '1'), postPicture: async (_ch, file, text) => void posts.push(`${text} (${file})`) };
    },
    ask: async (name, text) => (await o.asking, { text: `${name} says: ${text.length} letters`, remember: ['runs are fine'] }),
    resume: async (run, w) => `Resumed ${run}${w ? ` with ${w}` : ''}.`,
    runSchedule: async (id) => `Started ${id}.`,
    place: () => (o.off ? undefined : PLACE),
    folder: '/p/antiphon',
    ledger,
    reopen: async () => deskChat,
    makeProject: (name) => {
      if (o.noProject) throw new Error(o.noProject);
      return { folder: `/w/${name}`, isNew: !o.exists };
    },
    openProject: async (folder) => {
      o.opened.push(folder);
      if (o.stuck) return new Promise(() => {});
      if (o.opens) setTimeout(() => (o.there = 'w9'), 15);
    },
    windowWith: () => o.there,
    openWait: { every: 5, for: 60 },
    screenshot: async () => ({ text: 'The window' }),
    problem: () => {},
  });
  /** As if it was just taken. */
  const receive = (letter: Letter) => d.receive({ id: `m${++n}`, letter });
  return { c, d, posts, o, ledger, receive, id: () => d.chats()[0].id };
}

const FROM = { on: 'telegram', channel: '13', person: '13' } as const;

test('desk: a message is typed into its chat, and the answer is posted when the turn ends, with whose it is', async () => {
  const s = desk();
  await s.receive({ kind: 'say', chat: s.id(), text: 'run the tests', from: FROM });
  assert.deepEqual(s.c.sent, ['run the tests']);
  s.c.answer('All 640 pass.');
  await tick(5);
  assert.deepEqual(s.posts, ['[antiphon · Fix the tests]\n\nAll 640 pass.']);
  assert.deepEqual(s.d.placeOf(s.c as any), { on: 'telegram', channel: '13', name: 'the remote chat', person: '13', personName: 'you' }, 'its questions go to the remote chat for a while');
});

test('desk: a message for a busy chat waits for the end of the turn, and a command is not passed on as one', async () => {
  const s = desk();
  s.c.busy = true;
  await s.receive({ kind: 'say', chat: s.id(), text: '/clear', from: FROM });
  assert.deepEqual(s.c.sent, []);
  s.c.answer('Done with the other thing.');
  await tick(5);
  assert.deepEqual(s.c.sent, ['From my phone: /clear'], 'a stranger’s /clear must not reach the agent as a command');
});

test('desk: a closed chat, another remote chat, a new chat, an assistant, a resume and a schedule', async () => {
  const s = desk();
  await s.receive({ kind: 'say', chat: 'gone', text: 'x', from: FROM });
  assert.match(s.posts.at(-1)!, /^“x” didn’t arrive: that chat was just closed/);
  await s.receive({ kind: 'say', chat: s.id(), text: 'x', from: { ...FROM, channel: '99' } });
  assert.deepEqual(s.c.sent, [], 'the user chose another chat since');
  await s.receive({ kind: 'new', from: FROM });
  assert.equal(s.posts.length, 1, 'a chat that was opened for a message says nothing');
  await s.receive({ kind: 'ask', assistant: 'workflow-admin', text: 'how?', from: FROM, author: 'you' });
  assert.equal(s.posts.at(-1), '[antiphon · workflow-admin]\n\nworkflow-admin says: 4 letters\n\nIt keeps in mind:\n- runs are fine');
  await s.receive({ kind: 'resume', run: '1a2b', with: 'codex', from: FROM });
  assert.equal(s.posts.at(-1), 'Resumed 1a2b with codex.');
  await s.receive({ kind: 'schedule', schedule: 's1', from: FROM });
  assert.equal(s.posts.at(-1), 'Started s1.');
});

test('a chat that is used from the remote chat asks its questions there at once, labelled with its title', async (t) => {
  const posts: string[] = [];
  const replies: { ts: number; text: string }[] = [];
  let now = 100;
  let picked = false;
  const a = new AskOutside({
    waits: { after: 10_000, settled: 10, every: 10 },
    place: () => undefined,
    chatPlace: () => PLACE,
    isPicked: () => picked,
    chatId: () => 'c1',
    project: () => 'web',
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
  assert.match(posts[0] ?? '', /^\[web · Fix the tests\]\n\n\*\*Q0\*\*/, 'not after a minute: the user is away from the Mac');
  assert.match(posts[0], /Reply to this message with a number/, 'another chat is picked, so a plain number would go there');
  assert.equal(a.waiting()[0].chat, 'c1');
  replies.push({ ts: ++now, text: '2' });
  await tick(40);
  assert.deepEqual(result.answers, { Q0: 'Blue' });
  picked = true;
  f.questions(1);
  await tick(40);
  assert.match(posts.at(-1)!, /\n\nAnswer with a number or in your own words\.$/, 'now a plain number gets there');
});

test('desk: when the chat asked something, a plain “2” or “yes” is the answer, also in a turn that began in VS Code', async () => {
  const s = desk();
  s.c.busy = s.c.waitingForAnswer = true;
  s.c.openAsk = {
    kind: 'question',
    id: 4,
    number: 1,
    total: 1,
    question: 'Use a workflow?',
    header: '',
    multiSelect: false,
    options: [
      { label: 'Use /build', description: '' },
      { label: 'Go on without', description: '' },
    ],
  };
  await s.receive({ kind: 'say', chat: s.id(), text: '2', from: FROM });
  assert.deepEqual([s.c.answers, s.c.sent], [['Go on without'], []]);
  s.c.answer('Done.');
  await tick(5);
  assert.deepEqual(s.posts, ['[antiphon · Fix the tests]\n\nDone.']);
});

test('desk: a spoken answer only counts after a yes, however that comes', async () => {
  const s = desk();
  const ask = (id: number) => {
    s.c.busy = s.c.waitingForAnswer = true;
    s.c.openAsk = {
      kind: 'question',
      id,
      number: 1,
      total: 1,
      question: 'Which?',
      header: '',
      multiSelect: false,
      options: [
        { label: 'Red', description: '' },
        { label: 'Blue', description: '' },
      ],
    };
  };
  const say = (text: string, spoken = false) => s.receive({ kind: 'say', chat: s.id(), text, from: FROM, spoken });
  ask(4);
  await say('number two', true);
  assert.deepEqual([s.c.answers, s.posts], [[], ['I heard: “number two”, which is **Blue**. Is that right?\n\nWrite yes, or answer again.']]);
  await say('no');
  assert.deepEqual([s.c.answers, s.posts.at(-1)], [[], '**Which?**\n1. Red\n2. Blue']);
  await say('the first one', true);
  await say('yes', true);
  assert.deepEqual(s.c.answers, ['Red']);
  ask(5);
  await say('blue', true);
  await say('1');
  assert.deepEqual(s.c.answers, ['Red', 'Red'], 'a written answer needs no yes');
  ask(6);
  await say('yes');
  assert.deepEqual(s.c.answers.at(-1), 'yes', 'what was heard for another question is over');
});

test('desk: a chat that can’t be opened is told, and nothing waits for it any more', async () => {
  const s = desk();
  s.o.noNew = 'no agent is signed in';
  s.ledger.change((l) => ({ ...l, pick: { opening: 'm1' }, letters: [{ id: 'm1', window: 'w1', letter: { kind: 'new', from: FROM }, state: 'taken', at: 0 }] }));
  await s.receive({ kind: 'new', from: FROM });
  assert.deepEqual(s.posts, ['No new chat could be opened: no agent is signed in']);
  const { pick, ask, letters } = s.ledger.read();
  assert.deepEqual([pick, ask, letters], [undefined, true, []]);
});

/** A desk that has just taken the letter for /newcode shop, for which messages wait. */
function opening() {
  const s = desk();
  const letter: Letter = { kind: 'newcode', project: 'shop', from: FROM };
  s.ledger.change((l) => ({ ...l, pick: { opening: 'm1' }, letters: [{ id: 'm1', window: 'w1', letter, state: 'taken', at: 0 }] }));
  return { ...s, go: () => s.receive(letter) };
}

test('/newcode: the window makes the project, opens it, and passes the rest on to its window once that is there', async () => {
  const s = opening();
  const done = s.go();
  await tick(5);
  assert.deepEqual(s.posts, ['I made /w/shop and opened it in a new VS Code window. What you write next goes there once it is ready.']);
  assert.ok(isOpening(s.ledger.read().pick), 'what is written meanwhile waits');
  await done;
  assert.deepEqual(s.o.opened, ['/w/shop']);
  const [letter] = s.ledger.read().letters;
  assert.deepEqual([letter.window, letter.state, letter.letter], ['w9', 'sent', { kind: 'new', from: FROM, asked: true }]);

  const old = opening();
  old.o.exists = true;
  await old.go();
  assert.match(old.posts[0], /^\/w\/shop was there already\. I changed nothing in it and opened it in a new VS Code window\./);

  const open = opening();
  open.o.there = 'w1';
  await open.go();
  assert.deepEqual([open.posts, open.o.opened], [['/w/shop is open already, so I’m opening a new chat there.'], []], 'no second window');
  assert.equal(open.ledger.read().letters[0].window, 'w1');
});

test('/newcode: when the new window says nothing, the bot says why and what to do, and nothing waits for it any more', async () => {
  const s = opening();
  s.o.opens = false;
  await s.go();
  assert.match(s.posts.at(-1)!, /^\/w\/shop is there, but Antiphon doesn’t run in its window yet\. VS Code most likely doesn’t trust the folder/);
  assert.match(s.posts.at(-1)!, /press Add Folder and choose \/w\.\n\nThen write \/newcode shop again\.$/);
  const { pick, ask, letters } = s.ledger.read();
  assert.deepEqual([pick, ask, letters], [undefined, true, []]);

  assert.match(s.posts.at(-1)!, /- If VS Code asks whether you trust the authors, tick the box for the parent folder/, 'versions before 1.126 ask');

  // A command of VS Code that never comes back holds nothing up for longer.
  const stuck = opening();
  stuck.o.stuck = true;
  await stuck.go();
  assert.match(stuck.posts.at(-1)!, /doesn’t run in its window yet/);
  assert.equal(stuck.ledger.read().letters.length, 0);

  const no = opening();
  no.o.noProject = 'it is a file';
  await no.go();
  assert.deepEqual([no.posts, no.o.opened, no.ledger.read().letters], [['shop was not opened: it is a file'], [], []]);

  // The user picked something else before the first notice, so it promises nothing.
  const left = opening();
  left.ledger.change((l) => ({ ...l, pick: undefined }));
  await left.go();
  assert.equal(left.posts[0], 'I made /w/shop and opened it in a new VS Code window.');

  // The remote chat is stopped while it waits: the old one hears nothing more.
  const off = opening();
  off.o.opens = false;
  const ended = off.go();
  await tick(10);
  off.o.off = true;
  await ended;
  assert.deepEqual([off.posts.length, off.ledger.read().letters.length], [1, 0]);

  // The window closes while it waits: its letter stays, so that another window finds it and says so.
  const closing = opening();
  closing.o.opens = false;
  const done = closing.go();
  await tick(10);
  closing.d.dispose();
  await done;
  assert.deepEqual([closing.posts.length, closing.ledger.read().letters.length], [1, 1]);
});

test('desk: a new chat that opens after the user picked another one says where it is', async () => {
  const s = desk();
  const letter: Letter = { kind: 'new', from: FROM, asked: true };
  const kept = { author: 'Kim', at: Date.now(), opening: 'm1' };
  const open = (more: object) => {
    s.ledger.change((l) => ({ ...l, pick: undefined, with: undefined, kept: [], letters: [{ id: 'm1', window: 'w1', letter, state: 'taken', at: 0 }], ...more }));
    return s.d.receive({ id: 'm1', letter });
  };
  await open({ kept: [{ id: 'k', text: 'x', ...kept }] });
  assert.equal(s.posts.at(-1), 'Opened a new chat in antiphon. Your message went there. You picked something else meanwhile, so /sessions has it.');
  await open({ pick: { opening: 'm1' } });
  assert.equal(s.posts.at(-1), 'Opened a new chat in antiphon. Write what you want it to do.');
  await open({
    pick: { opening: 'm1' },
    kept: [
      { id: 'k', text: 'x', ...kept },
      { id: 'j', text: 'y', ...kept },
    ],
  });
  assert.equal(s.posts.at(-1), 'Opened a new chat in antiphon. Your messages went there.');
  await open({ pick: { opening: 'm1' }, with: { window: 'w1', name: 'memory-keeper', project: 'antiphon', folder: '/p/antiphon' } });
  assert.equal(s.posts.at(-1), 'Opened a new chat in antiphon. You talk to an assistant now, and /with off goes to the new chat.');
  const n = s.posts.length;
  await open({ letters: [] });
  assert.equal(s.posts.length, n, 'the remote chat was started anew meanwhile');
});

test('desk: a long question to an assistant holds up nothing else', async () => {
  const s = desk();
  let done = () => {};
  s.o.asking = new Promise((r) => (done = r));
  const letter = (id: string, l: Letter) => ({ id, window: 'w1', letter: l, state: 'sent' as const, at: 0 });
  s.ledger.change((l) => ({
    ...l,
    letters: [letter('a', { kind: 'ask', assistant: 'scout', text: 'how?', from: FROM, author: 'you' }), letter('b', { kind: 'say', chat: s.id(), text: 'go on', from: FROM })],
  }));
  s.d.collect();
  await tick(5);
  assert.deepEqual([s.c.sent, s.posts], [['go on'], []]);
  done();
  await tick(5);
  assert.match(s.posts[0], /scout says/);
});

test('desk: its question may say that a number is enough only while the chat is picked, and then a list takes no number', async () => {
  const s = desk();
  await s.receive({ kind: 'say', chat: s.id(), text: 'x', from: FROM });
  const c = s.c as any;
  assert.deepEqual([s.d.chatId(c), s.d.isPicked(c)], [s.id(), false]);
  s.ledger.change((l) => ({ ...l, pick: { window: 'w1', chat: s.id(), title: '', project: '', folder: '' }, choosing: { what: 'chats', at: 0 } }));
  assert.deepEqual([s.d.isPicked(c), s.ledger.read().choosing], [true, undefined]);
  s.ledger.change((l) => ({ ...l, with: { window: 'w1', name: 'scout', project: '', folder: '' } }));
  assert.equal(s.d.isPicked(c), false, 'an assistant gets what is written now');
});

test('desk: the agent stops suggesting workflows once the user is back at VS Code, or has not written for an hour', async () => {
  const s = desk();
  await s.receive({ kind: 'say', chat: s.id(), text: 'x', from: FROM });
  assert.deepEqual(s.o.outside, [true], 'its own message is none from VS Code');
  s.c.emit('user', 'typed in the panel');
  assert.deepEqual(s.o.outside, [true, false]);
  s.d.tick(Date.now() + 61 * 60_000);
  assert.deepEqual(s.o.outside, [true, false, false]);
});

test('desk: a permission is never given from there, and the message waits', async () => {
  const s = desk();
  s.c.busy = s.c.waitingForAnswer = true;
  s.c.openAsk = { kind: 'permission', id: 5, title: '', detail: '' };
  await s.receive({ kind: 'say', chat: s.id(), text: 'yes', from: FROM });
  assert.deepEqual([s.c.answers, s.c.sent], [[], []]);
  assert.match(s.posts[0], /waits for a permission, which you can only give at the Mac/);
});

test('desk: a window that can’t post leaves the answer to one that can, and a closed chat is told', async () => {
  const s = desk();
  s.o.unconnected = true;
  await s.receive({ kind: 'say', chat: s.id(), text: 'run the tests', from: FROM });
  s.c.answer('All pass.');
  await tick(5);
  assert.deepEqual([s.posts, s.ledger.read().tells.map((x) => x.text)], [[], ['[antiphon · Fix the tests]\n\nAll pass.']]);
  s.o.unconnected = false;
  await s.receive({ kind: 'say', chat: s.id(), text: 'again', from: FROM });
  s.c.emit('disposed');
  await tick(5);
  assert.deepEqual(s.posts, ['[antiphon · Fix the tests] was closed on the Mac before it answered.']);
});

test('ledger: of two windows that change it at once both changes count, and a broken file stops nobody', (t) => {
  const dir = tmp(t);
  const [a, b] = [new LedgerFile(dir), new LedgerFile(dir)];
  let raced = false;
  a.change((l) => {
    if (!raced) ((raced = true), b.change((x) => ({ ...x, done: [...x.done, 'b'] })));
    return { ...l, done: [...l.done, 'a'] };
  });
  assert.deepEqual(a.read().done, ['b', 'a']);
  fs.writeFileSync(path.join(dir, `ledger-${a.read().n + 1}.json`), '{"n":');
  assert.deepEqual(b.change((l) => ({ ...l, done: [...l.done, 'c'] })).done, ['b', 'a', 'c']);
  for (let i = 0; i < 70; i++) a.change((l) => ({ ...l, cursor: String(i) }));
  assert.ok(fs.readdirSync(dir).length <= 51, 'old versions are deleted');
});

// ---- Review fixes

test('review: two routers at once, as when a slow poll outlasted a heartbeat, type each phone message in once', async (t) => {
  const dir = tmp(t);
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')] })];
  const inbox: Message[] = ['/use 1', 'one', 'two', 'three'].map((text, i) => ({ id: String(i + 1), text, author: 'Kim', authorId: '13', trusted: true, url: '', at: '' }));
  const file = new LedgerFile(dir);
  let gate!: () => void;
  // oxlint-disable-next-line eslint/no-unused-vars -- it is awaited below, only its value is not used
  const slow = new Promise<void>((r) => (gate = r));
  const make = (wait: boolean) =>
    new RemoteRouter(file, {
      place: () => PLACE,
      messenger: async () => ({ read: async () => (wait && (await slow), { messages: inbox }), post: async () => 'x', postPicture: async () => {} }),
      windows: () => windows,
      status: async () => ({ text: '' }),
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
  assert.deepEqual(
    file.read().letters.map((x) => (x.letter as any).text),
    ['one', 'two', 'three'],
    'the second router finds them done',
  );
});

test('review: a router that lost its lease while it read stops before the next message', async (t) => {
  const dir = tmp(t);
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')] })];
  let owner = true;
  const file = new LedgerFile(dir);
  const r = new RemoteRouter(file, {
    place: () => PLACE,
    messenger: async () => ({
      read: async () => ({ messages: ['/use 1', 'one', 'two'].map((text, i) => ({ id: String(i + 1), text, author: 'Kim', authorId: '13', trusted: true, url: '', at: '' })) }),
      post: async () => ((owner = false), 'x'),
      postPicture: async () => {},
    }),
    windows: () => windows,
    status: async () => ({ text: '' }),
    mac: 'M',
    stillOwner: () => owner,
    problem: () => {},
  });
  await r.tick();
  assert.deepEqual(file.read().letters, [], 'after /use it was no longer the owner, so the new owner types the rest');
  assert.deepEqual(file.read().done, ['1']);
});

test('review: in the remote chat a Telegram reply to the agent’s answer goes to the chat, and a reply to a question does not', async (t) => {
  const windows = [windowOf('antiphon', { chats: [chat('c1', 'Fix the tests')], asks: [{ on: 'telegram', channel: '13', label: '[antiphon · /fix · 1a2b3c4d]', tag: '1a2b3c4d', ts: '40' }] })];
  const r = routing(t, windows);
  await r.write('/use 1');
  await r.write('and also the docs', { replyTo: '41' });
  assert.deepEqual(
    r.sent.map((x) => x.letter.kind),
    ['say'],
    'a reply to its answer',
  );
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
  assert.deepEqual(
    r.sent.map((x) => x.letter.kind),
    ['say'],
  );
});

test('re-review: Telegram tells the first line of the bot message a reply is to', async () => {
  const KIM = { id: 13, first_name: 'Kim', is_bot: false };
  const CHAT = { id: 13, type: 'private', first_name: 'Kim' };
  const updates = [
    {
      update_id: 1,
      message: {
        message_id: 50,
        date: 2_000_000_000,
        from: KIM,
        chat: CHAT,
        text: 'yes',
        reply_to_message: { message_id: 49, from: { id: 123456, is_bot: true }, text: '[antiphon · /build · 9f9f0000]\n\nShall I go on?' },
      },
    },
  ];
  const get = (async (url: string) => {
    const method = url.split('/').at(-1)!;
    const result = method === 'getUpdates' ? updates : method === 'getMe' ? { id: 123456, is_bot: true, username: 'my_bot' } : KIM;
    return new Response(JSON.stringify({ ok: true, result }));
  }) as typeof fetch;
  const { Telegram } = await import('@antiphon/core/messengers/telegram');
  const api = new Telegram('123456:abcdefghij-klmnopqrst_uv', get, 1);
  const [m] = (await api.read('13', { from: '2020-01-01T00:00:00Z', word: '', replies: true })).messages;
  assert.deepEqual([m.replyTo, m.replyToLine], ['49', '[antiphon · /build · 9f9f0000]']);
});

test('review: Telegram gives replies to the bot to the remote chat only when asked, with what they reply to', async () => {
  const KIM = { id: 13, first_name: 'Kim', is_bot: false };
  const CHAT = { id: 13, type: 'private', first_name: 'Kim' };
  const updates = [
    { update_id: 1, message: { message_id: 50, date: 2_000_000_000, from: KIM, chat: CHAT, text: 'more please', reply_to_message: { message_id: 49, from: { id: 123456, is_bot: true } } } },
  ];
  const get = (async (url: string) => {
    const method = url.split('/').at(-1)!;
    const result = method === 'getUpdates' ? updates : method === 'getMe' ? { id: 123456, is_bot: true, username: 'my_bot' } : KIM;
    return new Response(JSON.stringify({ ok: true, result }));
  }) as typeof fetch;
  const { Telegram } = await import('@antiphon/core/messengers/telegram');
  const api = new Telegram('123456:abcdefghij-klmnopqrst_uv', get, 1);
  assert.equal((await api.read('13', { from: '2020-01-01T00:00:00Z', word: '' })).messages.length, 0, 'the Inbox still leaves them to workflows');
  const [m] = (await api.read('13', { from: '2020-01-01T00:00:00Z', word: '', replies: true })).messages;
  assert.deepEqual([m.text, m.replyTo], ['more please', '49']);
});

test('review: a chat whose end of turn never came is still answered, and what waited goes in', async () => {
  const s = desk();
  s.c.sendText = async (text: string) => void (s.c.sent.push(text), (s.c.busy = true));
  await s.receive({ kind: 'say', chat: s.id(), text: 'first', from: FROM });
  await s.receive({ kind: 'say', chat: s.id(), text: 'second', from: FROM });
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
  void s.receive({ kind: 'say', chat: s.id(), text: 'run the tests', from: FROM });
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
