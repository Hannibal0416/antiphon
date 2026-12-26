import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { test } from 'node:test';
import { Here, type HereOptions } from '../../src/live/here';
import { BotOwners } from '../../src/live/lease';
import { sharedDir } from '../../src/live/files';
import type { Message, Messenger } from '../../src/messengers/api';
import { tick } from '../helpers/conversation';

/**
 * The whole way, with real files in a temporary home folder: two VS Code windows, one remote chat in a messenger that
 * only remembers, and a chat that answers. Nothing is stubbed between the parts: registry, lease, mail, router and desk.
 */

class Chat extends EventEmitter {
  busy = false;
  waitingForAnswer = false;
  title: string | undefined;
  sent: string[] = [];
  async sendText(text: string) {
    this.sent.push(text);
    this.busy = true;
    setTimeout(() => {
      this.emit('assistantText', `Done: ${text}`);
      this.busy = false;
      this.emit('assistantEnd');
    }, 5);
  }
}

function phone() {
  const inbox: Message[] = [];
  const posts: string[] = [];
  let id = 0;
  const api: Messenger = {
    read: async (_c, { cursor }) => ({ messages: inbox.filter((m) => Number(m.id) > Number(cursor ?? 0)), cursor: inbox.at(-1)?.id ?? cursor }),
    post: async (_c, text) => (posts.push(text), String(1000 + posts.length)),
    reply: async () => {},
    channels: async () => [],
    members: async () => [],
    replyBy: async () => undefined,
  };
  const write = (text: string) => void inbox.push({ id: String(++id), text, author: 'Kim', authorId: '13', trusted: true, url: '', at: new Date().toISOString() });
  return { api, posts, write };
}

function window(id: string, project: string, p: ReturnType<typeof phone>, chats: { title: string; c: Chat }[]): Here {
  const o: HereOptions = {
    id,
    app: 'Visual Studio Code',
    folder: `/projects/${project}`,
    owners: new BotOwners(sharedDir('telegram'), id),
    chats: () => chats.map((x) => ({ key: x.c, title: x.title, agent: 'Claude', model: 'Opus 4.7', opened: x.c as any, open: () => x.c as any })),
    newChat: () => {
      const c = new Chat();
      chats.push({ title: 'New chat', c });
      return { key: c, title: 'New chat', agent: 'Claude', model: '', opened: c as any, open: () => c as any };
    },
    messenger: async () => p.api,
    waiting: () => [],
    runs: () => [],
    assistants: () => [],
    schedules: () => [],
    ask: async () => ({ text: '', remember: [] }),
    resume: async () => '',
    runSchedule: async () => '',
    telegram: async () => undefined,
    pump: async () => {},
    canReach: async () => true,
    problem: (text) => assert.fail(text),
  };
  return new Here(o);
}

test('the whole story: from the phone, list the chats of two windows, pick one, and get its answer back', async (t) => {
  assert.ok(sharedDir().startsWith(os.homedir()) && !os.homedir().startsWith('/Users/'), 'the tests have a home folder of their own');
  const p = phone();
  const fixing = new Chat();
  const docs = new Chat();
  const one = window('w1', 'antiphon', p, [{ title: 'Fix the tests', c: fixing }]);
  const two = window('w2', 'web', p, [{ title: 'Docs', c: docs }]);
  t.after(() => (one.dispose(), two.dispose(), fs.rmSync(sharedDir(), { recursive: true, force: true })));
  one.remote.write({ on: 'telegram', channel: '13', name: 'Kim', person: '13', personName: 'Kim' });
  one.registry.beat();
  two.registry.beat();
  const tickAll = async () => {
    await (one as any).tick();
    await (two as any).tick();
    await tick(20);
    await (one as any).tick();
    await (two as any).tick();
  };

  p.write('/sessions');
  await tickAll();
  assert.equal(p.posts.length, 1, 'one window answers, the one that holds the lease');
  assert.match(p.posts[0], /: 2 open chats\n1\. antiphon · Fix the tests · Claude, Opus 4\.7 · idle\n2\. web · Docs · Claude, Opus 4\.7 · idle$/);

  p.write('/use 2');
  await tickAll();
  assert.equal(p.posts.at(-1), 'Now talking to [web · Docs]. Write what you want it to do.');

  p.write('write the changelog');
  await tickAll();
  await tick(30);
  await tickAll();
  assert.deepEqual([docs.sent, fixing.sent], [['write the changelog'], []], 'it went to the other window, and only there');
  assert.equal(p.posts.at(-1), '[web · Docs]\n\nDone: write the changelog');

  p.write('/new antiphon');
  await tickAll();
  assert.equal(p.posts.at(-1), 'Opened a new chat in antiphon, and picked it. Write what you want it to do.');
  p.write('hello there');
  await tickAll();
  await tick(30);
  await tickAll();
  assert.equal(p.posts.at(-1), '[antiphon · New chat]\n\nDone: hello there');

  // The window that read the remote chat closes: the other one takes over and nothing is answered twice.
  const reader = (one as any).routerLease.isOwner ? one : two;
  const other = reader === one ? two : one;
  reader.dispose();
  const before = p.posts.length;
  (other as any).leaseTick(); // its own heartbeat timer
  for (let i = 0; i < 2; i++) await (other as any).tick();
  p.write('/sessions');
  await (other as any).tick();
  assert.equal(p.posts.length, before + 1, 'the other window took over at once, as the lease was given back');
  assert.match(p.posts.at(-1)!, /: \d open chats?/);
});
