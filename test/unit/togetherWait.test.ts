import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { infosOf, last, slowTwo, textOf, twoPrograms } from '../helpers/together';
import { steps, until } from '../helpers/window';

// A conversation can take a while to open, because an agent still stops there. Nothing that the user writes meanwhile may be
// lost or go to another conversation, and no wait may last for ever.

test('waiting: what is written right after Open Again goes to that conversation', async (t) => {
  const w = await slowTwo(t, { stop: 0.7 });
  w.here.say({ type: 'send', text: steps({ sleep: 1500 }) });
  await until(() => w.chat.conversation.busy, 'it works');
  w.app.answers.push(() => 'Open Again');
  w.page.close();
  await until(() => w.pages.at(-1) !== w.page && w.window.chats.all.at(-1) !== w.chat, 'the new tab');
  const again = w.pages.at(-1)!.look();
  again.say({ type: 'send', text: steps({ say: 'Still here' }) });
  await until(() => textOf(again.got).includes('Still here'), 'the answer');
  assert.equal(w.window.chats.all.at(-1)!.session, w.session);
  assert.equal(again.got.map((e) => e.type).lastIndexOf('clear') < again.got.findIndex((e) => e.type === 'user'), true, 'it stays on the page');
});

test('waiting: a conversation that doesn’t open gives the message back, and begins no other one', async (t) => {
  const w = await slowTwo(t, {});
  w.window.commands.newChat();
  const chat = w.window.chats.all.at(-1)!;
  const tab = w.pages.at(-1)!.look();
  const opening = chat.load('copilot', w.session, w.project);
  tab.say({ type: 'send', text: 'Where does this go?' });
  tab.say({ type: 'newSession' });
  await assert.rejects(opening, /open in another chat of this window/);
  assert.deepEqual(last(tab, 'setInput'), { type: 'setInput', text: 'Where does this go?', adds: true });
  assert.match(infosOf(tab.got), /was not sent/);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual([chat.session, textOf(tab.got)], [undefined, '']);
});

test('waiting: a server that the agent left running doesn’t keep its conversation closed', async (t) => {
  const w = await slowTwo(t, { leaves: 9 });
  w.page.close();
  w.window.commands.newChat();
  const chat = w.window.chats.all.at(-1)!;
  const began = Date.now();
  await chat.load('copilot', w.session, w.project);
  assert.equal(chat.session, w.session);
  assert.ok(Date.now() - began < 3000);
});

test('waiting: an agent that hangs when it starts is stopped, and the other window goes on', async (t) => {
  const w = await slowTwo(t, {});
  await w.two.follow(w.others[0]);
  const there = w.pages.at(-1)!.look();
  await until(() => last(there, 'shared')?.runsIn, 'it is shown there');
  fs.writeFileSync(path.join(w.dir, 'hangs'), '');
  w.chat.conversation.setupChanged();
  w.here.say({ type: 'send', text: 'Go on' });
  await until(() => !w.chat.conversation.busy && w.running().length, 'it starts again');
  w.page.close();
  fs.rmSync(path.join(w.dir, 'hangs'));
  const end = Date.now() + 9000;
  while (!infosOf(there.got).includes('It goes on here') && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  assert.match(infosOf(there.got), /It goes on here/);
  there.say({ type: 'send', text: steps({ say: 'Well again' }) });
  await until(() => textOf(there.got).includes('Well again'), 'the answer');
  assert.equal(w.two.chats.all.at(-1)!.session, w.session);
});

test('waiting: a window that stands still is given up after a moment', async (t) => {
  const { there, open } = await twoPrograms(t);
  const third = open('Third App');
  await until(() => third.others.some((o) => o.app === 'VS Code'), 'the third one lists it');
  there.freeze();
  await assert.rejects(third.window.follow(third.others.find((o) => o.app === 'VS Code')!), /VS Code doesn't answer/);
});
