import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { SavedConversations } from '@antiphon/core/agents/common/agent';
import type { Conversation } from '@antiphon/core/conversation';
import { press } from '../helpers/app';
import { infosOf, last, said, slowTwo, textOf } from '../helpers/together';
import { steps, until } from '../helpers/window';

// A conversation can take a while to open, because an agent still stops there. Nothing that the user writes meanwhile may be
// lost or go to another conversation, and no wait may last for ever.

/** Something else than its agent does with saved conversations. */
function saves(t: TestContext, { agent }: Conversation, other: Partial<SavedConversations>) {
  const { saved, can } = agent;
  Object.assign(agent, { saved: () => ({ ...saved({} as never), ...other }), can: { ...can, rewind: true } });
  t.after(() => Object.assign(agent, { saved, can }));
}

test('waiting: what is written right after Open Again goes to that conversation', async (t) => {
  const w = await slowTwo(t, { stop: 0.7 });
  w.here.say({ type: 'send', text: steps({ sleep: 1500 }) });
  await until(() => w.chat.conversation.busy, 'it works');
  w.app.answers.push(() => 'Open Again');
  w.page.close();
  await until(() => w.pages.at(-1) !== w.page && w.window.chats.all.at(-1) !== w.chat, 'the new tab');
  const again = w.pages.at(-1)!.look();
  again.say({ type: 'send', text: steps({ say: 'Still here' }) });
  await until(() => said(again, 'Still here'), 'the answer');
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

test('waiting: what is written right after Rewind and Fork goes to the copy', async (t) => {
  const w = await slowTwo(t, { stop: 0.7 });
  const c = w.chat.conversation;
  // This agent can't copy one itself.
  saves(t, c, { fork: async () => ({ id: 'copy', text: 'Hello' }), history: async () => [{ role: 'user', id: 'u1', text: 'Hello' }] });
  w.app.answers.push(press('Fork conversation'));
  w.here.say({ type: 'rewind', id: 'u1' });
  await until(() => !w.app.answers.length, 'it was asked what to do');
  await new Promise((r) => setTimeout(r, 100));
  w.here.say({ type: 'send', text: steps({ say: 'In the copy' }) });
  await until(() => said(w.here, 'In the copy'), 'the answer');
  assert.equal(w.chat.session, 'copy');
  assert.match(infosOf(w.here.got), /This is a copy/);
});

test('waiting: two that overlap, of which the last one fails, leave a chat that works', async (t) => {
  const w = await slowTwo(t, {});
  w.window.commands.newChat();
  const chat = w.window.chats.all.at(-1)!;
  const tab = w.pages.at(-1)!.look();
  let fail = () => {};
  saves(t, chat.conversation, { fork: () => new Promise((_, reject) => (fail = () => reject(new Error('no copy')))) });
  await chat.load('copilot', 'first', w.project);
  chat.fork();
  await chat.load('copilot', 'quick', w.project);
  await new Promise((r) => setTimeout(r, 20));
  tab.say({ type: 'send', text: 'Where does this go?' });
  fail();
  await until(() => tab.of('setInput').length, 'it is back in the box');
  tab.say({ type: 'send', text: steps({ say: 'It works' }) });
  await until(() => said(tab, 'It works'), 'the answer');
  assert.equal(chat.session, 'quick');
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

test('waiting: whoever still has a chat that was closed can’t start an agent with it', async (t) => {
  const w = await slowTwo(t, {});
  w.page.close();
  w.chat.conversation.setupChanged();
  await assert.rejects(w.chat.conversation.loadMeta(), /the chat was closed/);
  await until(() => !w.running().length, 'its agent has stopped');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(w.running(), []);
});
