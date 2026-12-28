import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { test } from 'node:test';
import { Here, type HereOptions } from '@antiphon/core/live/here';
import { BotOwners } from '@antiphon/core/live/lease';
import { sharedDir } from '@antiphon/core/live/files';
import { makeProject, projectsFolder } from '@antiphon/core/projects';
import type { Message, Messenger } from '@antiphon/shared/messengers/api';
import { tick } from '../helpers/conversation';

/**
 * The whole way, with real files in a temporary home folder: two VS Code windows, one remote chat in a messenger that
 * only remembers, and a chat that answers. Nothing is stubbed between the parts: registry, lease, ledger, router and desk.
 */

class Chat extends EventEmitter {
  savedSessionId: string | undefined;
  agent = { id: 'claude' };
  workingDir = '/projects';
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
    postPicture: async (_c, file, text) => void posts.push(`${text} (${file})`),
    reply: async () => {},
    channels: async () => [],
    members: async () => [],
    replyBy: async () => undefined,
  };
  const write = (text: string) => void inbox.push({ id: String(++id), text, author: 'Kim', authorId: '13', trusted: true, url: '', at: new Date().toISOString() });
  return { api, posts, write };
}

function window(id: string, project: string, p: ReturnType<typeof phone>, chats: { title: string; c: Chat }[], more: Partial<HereOptions> = {}): Here {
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
    reopen: async ({ title, session }) => {
      const c = new Chat();
      c.savedSessionId = session;
      chats.push({ title, c });
      return { key: c, title, agent: 'Claude', model: '', opened: c as any, open: () => c as any };
    },
    makeProject: (name) => makeProject(projectsFolder(''), name),
    openProject: async () => assert.fail('no project was asked for'),
    screenshot: async () => ({ text: 'a window' }),
    answered: () => {},
    used: () => 0,
    messenger: async () => p.api,
    waiting: () => [],
    runs: () => ({ runs: [], ended: {} }),
    assistants: () => [],
    schedules: () => [],
    ask: async () => ({ text: '', remember: [] }),
    resume: async () => '',
    runSchedule: async () => '',
    telegram: async () => undefined,
    pump: async () => {},
    canReach: async () => true,
    problem: (text) => assert.fail(text),
    ...more,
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
  assert.match(p.posts[0], /: 2 open chats\n1\. antiphon · Fix the tests · Claude, Opus 4\.7 · idle\n2\. web · Docs · Claude, Opus 4\.7 · idle\n\nReply with a number to pick one\.$/);

  p.write('2');
  await tickAll();
  assert.equal(p.posts.at(-1), 'Now talking to [web · Docs].');

  p.write('write the changelog');
  await tickAll();
  await tick(30);
  await tickAll();
  assert.deepEqual([docs.sent, fixing.sent], [['write the changelog'], []], 'it went to the other window, and only there');
  assert.equal(p.posts.at(-1), '[web · Docs]\n\nDone: write the changelog');

  p.write('/use 1');
  await tickAll();
  p.write('/newchat');
  await tickAll();
  assert.equal(p.posts.at(-1), 'Opened a new chat in antiphon. Write what you want it to do.');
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

test('a reload in the middle: the same conversation goes on, and a message that was being answered is not lost without a word', async (t) => {
  const p = phone();
  const docs = new Chat();
  docs.savedSessionId = 's-docs';
  const one = window('w1', 'antiphon', p, [{ title: 'Fix the tests', c: new Chat() }]);
  let two = window('w2', 'web', p, [{ title: 'Docs', c: docs }]);
  t.after(() => (one.dispose(), two.dispose(), fs.rmSync(sharedDir(), { recursive: true, force: true })));
  one.remote.write({ on: 'telegram', channel: '13', name: 'Kim', person: '13', personName: 'Kim' });
  const round = async (n = 1) => {
    for (let i = 0; i < n; i++) {
      for (const w of [one, two]) await (w as any).tick();
      await tick(10);
    }
  };
  one.registry.beat();
  two.registry.beat();
  await round();
  p.write('/use 2');
  docs.sendText = async (text) => void (docs.sent.push(text), (docs.busy = true)); // a long turn
  await round(2);
  p.write('write the changelog');
  await round(2);
  assert.deepEqual(docs.sent, ['write the changelog']);
  // VS Code reloads that window. The tab is only opened again once the user looks at it.
  two.dispose();
  p.write('and the readme');
  const again: { title: string; c: Chat }[] = [];
  two = window('w3', 'web', p, again);
  two.registry.beat();
  (one as any).leaseTick();
  await round(8);
  assert.ok(p.posts.some((x) => x.startsWith('The window of that chat was closed or reloaded before I could post an answer to “write the changelog”')));
  assert.deepEqual(
    again.map((x) => [x.title, x.c.savedSessionId, x.c.sent]),
    [['Docs', 's-docs', ['and the readme']]],
    'the same conversation, opened again in the new window',
  );
  assert.equal(p.posts.at(-1), '[web · Docs]\n\nDone: and the readme');
});

test('/newcode, the whole way: the folder is made, its window opens, and the next message is typed in there', async (t) => {
  const p = phone();
  const home = projectsFolder('');
  const [one, web]: Here[] = [];
  const windows: Here[] = [one, web].filter(Boolean);
  const chats: { title: string; c: Chat }[] = [{ title: 'Side', c: new Chat() }];
  const opened: string[] = [];
  /** What VS Code does: a new window, in which Antiphon starts a moment later. */
  const openProject = async (folder: string) => {
    opened.push(folder);
    setTimeout(() => {
      const w = window(`w${windows.length + 1}`, 'shop', p, chats, { folder, openProject });
      windows.push(w);
      w.registry.beat();
    }, 30);
  };
  const old = new Chat();
  windows.push(window('w1', 'antiphon', p, [{ title: 'Fix the tests', c: old }], { openProject }), window('w2', 'web', p, [{ title: 'Docs', c: new Chat() }], { openProject }));
  t.after(() => {
    for (const w of windows) w.dispose();
    for (const dir of [sharedDir(), home]) fs.rmSync(dir, { recursive: true, force: true });
  });
  windows[0].remote.write({ on: 'telegram', channel: '13', name: 'Kim', person: '13', personName: 'Kim' });
  for (const w of windows) w.registry.beat();
  const round = async (n: number) => {
    for (let i = 0; i < n; i++) {
      for (const w of [...windows]) await (w as any).tick();
      await tick(10);
    }
  };
  await round(1);
  p.write('/use 1');
  await round(1);
  p.write('/newcode shop');
  p.write('make a page');
  await round(2);
  assert.ok(fs.statSync(`${home}/shop`).isDirectory());
  assert.deepEqual(opened, [`${home}/shop`], 'by one of the two windows only');
  assert.equal(p.posts.at(-1), 'I made ~/workspace/shop and opened it in a new VS Code window. What you write next goes there once it is ready.');
  await tick(1100); // it looks for the window every second
  await round(6);
  assert.deepEqual(p.posts.slice(-2), ['Opened a new chat in shop. Your message went there.', '[shop · New chat]\n\nDone: make a page']);
  assert.deepEqual([chats.map((x) => x.c.sent), old.sent], [[[], ['make a page']], []], 'in the new chat, and not in the one from before');

  // Only on a disk of a Mac are both names the same folder. projects.test.ts plays that on Linux.
  p.write(fs.existsSync(`${home}/SHOP`) ? '/newcode Shop' : '/newcode shop');
  await round(3);
  assert.ok(p.posts.includes('~/workspace/shop is open already, so I’m opening a new chat there.'));
  assert.equal(opened.length, 1);

  // A window that was not reloaded after an update can't take the chat. It has the folder open, so it counts as none.
  const live = sharedDir('live', 'w3.json');
  const { remote, ...older } = JSON.parse(fs.readFileSync(live, 'utf8'));
  const find = (windows[0] as any).desk.host.windowWith as (folder: string) => string | undefined;
  assert.deepEqual([remote, find(`${home}/shop`)], [2, 'w3']);
  fs.writeFileSync(live, JSON.stringify(older));
  assert.equal(find(`${home}/shop`), undefined);
});
