import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FromPhone } from '@antiphon/shared/phone/messages';
import { phone } from '../helpers/phonePage';
import { textOf } from '../helpers/together';
import { steps, until } from '../helpers/window';

test('phone: its page adds itself with a key that can’t be taken out, opens a chat and writes in it', async (t) => {
  const p = await phone(t);
  await assert.rejects(crypto.subtle.exportKey('jwk', p.me.keys.privateKey), /not extractable/);
  const { here } = await p.chat('Hello');
  await until(p.chatNow, 'the chat in the list');
  assert.deepEqual(p.there, [true]);
  const { window, chat } = p.chatNow()!;
  await p.mac.do({ type: 'open', chat: { window, chat } });
  await until(() => p.events().some((e) => e.type === 'assistantEnd'), 'what was said');
  await p.mac.do({ type: 'do', chat: { window, chat }, command: { type: 'send', text: steps({ say: 'I heard you' }) } });
  // What was asked for has these words too.
  await until(() => textOf(p.events()).endsWith('\nI heard you') && textOf(p.events()) === textOf(here.got), 'the answer');
  await assert.rejects(p.mac.do({ type: 'do', chat: { window, chat }, command: { type: 'openSettings' } } as FromPhone), /only works on your Mac/);
});

test('phone: its page loses nothing and does nothing twice, in a tunnel and when answers get lost', async (t) => {
  const p = await phone(t);
  const { here } = await p.chat('Hello');
  await until(p.chatNow, 'the chat in the list');
  const { window, chat } = p.chatNow()!;
  await p.mac.do({ type: 'open', chat: { window, chat } });
  p.net.loses = 2;
  const text = steps({ say: 'Only once' });
  await p.mac.do({ type: 'do', chat: { window, chat }, command: { type: 'send', text } });
  const sent = p.net.posts.filter((b) => b.includes('Only once'));
  assert.equal(sent.length, 3);
  assert.equal(new Set(sent.map((b) => JSON.parse(b).key)).size, 1);
  await until(() => textOf(p.events()).includes('Only once'), 'the answer');
  p.cut();
  here.say({ type: 'send', text: steps({ say: 'Said in the tunnel' }) });
  const late = p.mac.do({ type: 'do', chat: { window, chat }, command: { type: 'model', value: 'big-sonnet', label: '' } });
  await until(() => p.there.at(-1) === false && textOf(here.got).includes('Said in the tunnel'), 'the phone is away');
  p.net.isOff = false;
  await late;
  await until(() => textOf(p.events()).includes('Said in the tunnel'), 'it goes on');
  assert.equal(textOf(p.events()), textOf(here.got));
  assert.equal(p.got.filter((m) => m.type === 'hello').length, 1, 'on the same line');
  assert.equal(here.of('user').filter((e) => e.text === text).length, 1);
});

test('phone: its page opens its chats again when another window has the door, and stops when it is removed', async (t) => {
  const p = await phone(t);
  await p.chat('Hello');
  await until(p.chatNow, 'the chat in the list');
  const { window, chat } = p.chatNow()!;
  await p.mac.do({ type: 'open', chat: { window, chat } });
  // As a new door does: it knows nothing of the sessions and lines of the one before.
  await p.hub.ask('phone.turn', { on: false });
  p.got.length = 0;
  await p.turnOn();
  await until(() => p.got.some((m) => m.type === 'open'), 'it is open again');
  await until(() => p.events().some((e) => e.type === 'assistantEnd'), 'with what was said');
  await p.hub.ask('phone.remove', { id: (await p.view()).devices[0].id });
  await until(() => p.got.at(-1)?.type === 'removed', 'it stops');
  const { length } = p.net.posts;
  await assert.rejects(p.mac.do({ type: 'open', chat: { window, chat } }), /doesn’t know|not on the list/);
  assert.equal(p.got.filter((m) => m.type === 'removed').length, 1);
  assert.ok(p.net.posts.length <= length + 1);
});

test('phone: a chat that is opened again right after it was left stays open, also when a request was lost on the way', async (t) => {
  const w = await phone(t);
  const { here } = await w.chat('Hello');
  await until(w.chatNow, 'list');
  const { window, chat } = w.chatNow()!;
  const ref = { window, chat };
  await w.mac.do({ type: 'open', chat: ref });
  await until(() => w.events().some((e) => e.type === 'assistantEnd'), 'said');
  // One request is lost on the way there.
  w.net.isOff = true;
  const leave = w.mac.do({ type: 'leave', chat: ref });
  await new Promise((r) => setTimeout(r, 50));
  w.net.isOff = false;
  await w.mac.do({ type: 'open', chat: ref });
  await leave;
  w.got.length = 0;
  here.say({ type: 'send', text: steps({ say: 'NEWS' }) });
  await until(() => textOf(here.got).includes('NEWS'), 'on the Mac');
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(textOf(w.events()).includes('NEWS'), `the phone got only: ${w.got.map((m) => m.type).join()}`);
});
