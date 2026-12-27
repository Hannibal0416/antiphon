import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import type { ElsewhereChat } from '@antiphon/core/together/following';
import { Keeper, type Writer } from '@antiphon/core/together/keeper';
import { otherWindow } from '../helpers/otherWindow';
import { infosOf, last, slowAgent, slowTwo, textOf, tool, twoWindows } from '../helpers/together';
import { startWindow, steps, until } from '../helpers/window';

// Two agents must never write to one conversation, however it is opened, left or closed. Agents are slow here to start and
// to stop, because that is when it could happen.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('one agent: a chat that starts something new lets go of the old conversation, once its agent has stopped', async (t) => {
  const w = await slowTwo(t, { stop: 1 });
  const [pid] = w.running();
  w.here.say({ type: 'newSession' });
  assert.ok(w.running().includes(pid), 'its agent is still there');
  assert.ok(!(await w.openThere(w.session)).follows, 'it is there now');
  assert.ok(!w.running().includes(pid), 'the other window waited for that');
});

test('one agent: a tab that comes back while the old window still closes has its conversation', async (t) => {
  const w = startWindow(t);
  slowAgent(w.dir, { stop: 1.2 });
  const old = w.start('same', 'VS Code');
  old.commands.newChat();
  const before = w.pages.at(-1)!.look();
  before.say({ type: 'send', text: 'Hello' });
  await until(() => before.of('assistantEnd').length && last(before, 'keep')?.chat.session, 'the answer');
  const kept = last(before, 'keep')!.chat;
  const leaving = old.leave().then(() => old.dispose());
  await wait(200);
  const now = w.start('same', 'VS Code');
  t.after(async () => {
    await now.leave();
    now.dispose();
  });
  now.commands.newChat();
  const chat = now.chats.all.at(-1)!;
  const tab = w.pages.at(-1)!.look();
  const back = chat.restore(kept);
  // Written while it still comes back, it must not go to a new conversation.
  tab.say({ type: 'send', text: steps({ say: 'Here again' }) });
  await wait(300);
  assert.deepEqual(tab.of('keep'), [], 'nothing is remembered in place of the conversation');
  await Promise.all([leaving, back]);
  assert.equal(chat.session, kept.session);
  await until(() => textOf(tab.got).includes('Here again'), 'the answer');
  assert.deepEqual([chat.session, last(tab, 'keep')?.chat.session], [kept.session, kept.session]);
  assert.equal(infosOf(tab.got), '');
});

test('one agent: a run in the background doesn’t go on with a conversation that another window has', async (t) => {
  const w = await slowTwo(t, {});
  const hub = w.hubView(w.two);
  const run = { id: 'r1', workflow: '/x', steps: ['A'], at: 0, state: 'suspended', title: 'T', request: 'R', agent: 'copilot', folder: w.project, cwd: w.project, session: w.session };
  const runs = path.join(w.dir, 'two', 'runs');
  fs.mkdirSync(runs, { recursive: true });
  fs.writeFileSync(path.join(runs, 'r1.json'), JSON.stringify({ ...run, background: 'project', agents: [], started: 1, updated: 2 }));
  await hub.ask('runs.resume', { id: 'r1' });
  await until(() => hub.got.some((e) => e.type === 'changed'), 'something happened');
  let now: { state: string; problem?: string } | undefined;
  for (const end = Date.now() + 5000; now?.state !== 'failed' && Date.now() < end; await wait(50)) [now] = await hub.ask('runs.list');
  assert.deepEqual([now?.state, now?.problem], ['failed', 'it is open in Test App']);
});

test('one agent: after another conversation was picked, the other window goes on with that one', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  const there = await w.follow();
  const chat = w.two.chats.all.at(-1)!;
  await w.window.chats.all.at(-1)!.conversation.attachSession('second', w.project);
  await until(() => chat.session === 'second', 'the other window knows');
  w.mine.close();
  await until(() => infosOf(there.got).includes('It goes on here'), 'it goes on');
  assert.equal(chat.session, 'second');
});

test('one agent: Accept on an edit of this window allows nothing in another one', async (t) => {
  const w = startWindow(t);
  const others: ElsewhereChat[] = [];
  let active: number | undefined;
  const window = w.start('mine', 'Antiphon', others, { open: () => false, finish: () => ({}), show: async () => {}, activeId: () => active });
  t.after(async () => {
    await window.leave();
    window.dispose();
  });
  const there = otherWindow(t, process.env.HOME!, w.project);
  await there.ready();
  there.say({ type: 'send', text: steps({ tool: { ...tool, title: 'rm -rf all', rawInput: { command: 'rm -rf all' } } }) });
  await until(() => others.some((o) => o.app === 'VS Code' && o.session), 'the chat of the other program');
  await window.follow(others.find((o) => o.app === 'VS Code')!);
  const followed = w.pages.at(-1)!.look();
  await until(() => last(followed, 'ask')?.ask, 'its question');
  window.commands.newChat();
  const mine = w.pages.at(-1)!.look();
  mine.say({ type: 'send', text: steps({ tool }) });
  await until(() => last(mine, 'ask')?.ask, 'a question of this window');
  // Each program counts from 1.
  active = last(mine, 'ask')!.ask!.id;
  assert.equal(last(followed, 'ask')!.ask!.id, active);
  window.commands.acceptEdit();
  await until(() => mine.of('assistantEnd').length, 'its own goes on');
  followed.say({ type: 'answerPermission', id: active + 1, answer: 'yes' });
  await wait(300);
  assert.ok(last(followed, 'ask')?.ask && last(there as never, 'ask')?.ask, 'the other one still waits');
  followed.say({ type: 'answerPermission', id: active, answer: 'no' });
  await until(() => there.of('assistantText').some((e) => e.text.includes('reject_once')), 'only the answer on its own page counts');
});

test('keeper: one writer at a time in a window, and one window at a time', async () => {
  const free: string[] = [];
  let taken = false;
  let listed: string | undefined;
  const keeper = new Keeper({ take: () => !taken, free: (s) => void free.push(s), keeps: () => !taken, openIn: () => listed }, 250);
  const lost: string[] = [];
  const writer = (name: string, isIn = true): Writer => ({ isIn: () => isIn, lost: (s) => void lost.push(`${name} ${s}`) });
  const [a, b, stopping] = [writer('a'), writer('b'), writer('c', false)];
  await keeper.take('s', a);
  await keeper.take('s', a);
  await assert.rejects(keeper.take('s', b), /another chat of this window/);
  keeper.free('s', b);
  assert.deepEqual(free, [], 'only the one that has it can let go');
  keeper.free('s', a);
  assert.deepEqual(free, ['s']);
  // One whose agent is just stopping is waited for.
  await keeper.take('s', stopping);
  setTimeout(() => keeper.free('s', stopping), 120);
  await keeper.take('s', b);
  taken = true;
  keeper.check();
  assert.deepEqual([lost, keeper.isUsed('s')], [['b s'], false]);
  await assert.rejects(keeper.take('s', a), /another window works in it/);
  listed = 'VS Code';
  await assert.rejects(keeper.take('s', a), /it is open in VS Code/);
  setTimeout(() => (taken = false), 100);
  listed = undefined;
  await keeper.take('s', a);
  const began = Date.now();
  await keeper.allFree(200);
  assert.ok(Date.now() - began >= 190);
});
