import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MacEvents } from '../../apps/phone/src/mac';
import { app, CHAT, SHOP, wait } from '../helpers/phoneApp';

// What the user typed on the phone, when a tunnel, another chat or iOS comes between.

const kept = (a: { window: { localStorage: Storage } }, name = 'drafts') => a.window.localStorage.getItem(name) ?? '';

test('phone app: a chat whose page can’t come keeps what was typed in it before', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  a.types('long draft');
  a.button('Other').click();
  assert.match(kept(a), /long draft/);
  a.connected(false);
  a.button('Fix the cart').click(); // its page can't come
  a.button('Other').click();
  assert.match(kept(a), /long draft/);
});

test('phone app: also when the phone is locked meanwhile', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  a.types('long draft');
  a.button('Other').click();
  a.button('Fix the cart').click();
  Object.defineProperty(a.document, 'hidden', { value: true, configurable: true });
  a.document.dispatchEvent(new a.window.Event('visibilitychange'));
  assert.match(kept(a), /long draft/);
});

test('phone app: a message that fails after its chat was left and opened again is in the box that the user sees', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  let fail!: (err: Error) => void;
  a.answers.do = () => new Promise((_, reject) => (fail = reject));
  await a.says({ type: 'send', text: 'KEEP THIS' });
  a.button('Other').click();
  a.button('Fix the cart').click();
  await a.says({ type: 'ready' });
  a.shown.length = 0;
  fail(new Error('Your Mac doesn’t answer.'));
  await wait();
  assert.deepEqual(
    a.shown.map((e) => e.type),
    ['error', 'setInput'],
  );
});

test('phone app: nothing of the chats stays on a phone that was removed', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  let fail!: (err: Error) => void;
  a.answers.do = () => new Promise((_, reject) => (fail = reject));
  await a.says({ type: 'send', text: 'PRIVATE' });
  a.button('Other').click();
  a.heard({ type: 'removed' });
  fail(new Error('This phone is not on the list'));
  await wait();
  assert.ok(!/PRIVATE/.test(kept(a)), kept(a));
});

test('phone app: without room for what was typed, everything else works', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  a.window.Storage.prototype.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  a.button('Other').click();
  assert.equal(a.text('.title'), 'Other');
});

test('phone app: a chat that was closed before a tunnel is still found after it', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  a.heard({ type: 'list', projects: [{ ...SHOP, chats: [] }] });
  a.heard({ type: 'closed', chat: CHAT, why: 'x', soon: true });
  a.connected(false);
  t.mock.timers.tick(31_000);
  const { length } = a.did;
  a.connected(true);
  a.heard({ type: 'list', projects: [{ ...SHOP, window: 'w2', chats: [{ ...CHAT, window: 'w2' }] }] });
  assert.equal(a.did.length, length + 1, a.text('.news'));
});

test('phone app: a new chat that comes late doesn’t take the user out of the one they went to', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  let made!: (v: unknown) => void;
  a.answers.newChat = () => new Promise((r) => (made = r));
  a.$('[aria-label="New chat in shop"]').click();
  a.button('Fix the cart').click();
  made({ window: 'w1', chat: 'c9' });
  await wait();
  assert.equal(a.text('.title'), 'Fix the cart');
});

test('phone app: nor does a new project', async (t) => {
  const a = await app(t);
  let made!: (v: unknown) => void;
  a.answers.newProject = () => new Promise((r) => (made = r));
  a.$('.newProject input').value = 'cafe';
  a.button('Make it').click();
  a.button('Fix the cart').click();
  made({ window: 'w1', chat: 'c9' });
  await wait();
  assert.equal(a.text('.title'), 'Fix the cart');
});

test('phone app: what takes long in one chat isn’t said above another', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  a.answers.do = () => new Promise(() => {});
  await a.says({ type: 'send', text: 'x' });
  a.button('Other').click();
  await a.says({ type: 'ready' });
  await wait(1700);
  assert.equal(a.text('.news'), '');
});

test('phone app: a chat is asked for once, however long that takes', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  a.heard({ type: 'closed', chat: CHAT, why: 'x', soon: true });
  const { length } = a.did;
  a.answers.open = () => new Promise(() => {});
  for (let i = 0; i < 5; i++) t.mock.timers.tick(1000);
  assert.ok(a.did.length - length <= 1, `opens under way at once: ${a.did.length - length}`);
});

test('phone app: what was on its way when iOS ended the page is in the box the next time', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  let end!: (v: unknown) => void;
  a.answers.do = () => new Promise((r) => (end = r));
  await a.says({ type: 'send', text: 'IN FLIGHT' });
  let next!: MacEvents;
  a.openApp(
    () => {},
    (on) => ((next = on), { do: async () => undefined }),
  );
  assert.match(kept(a), /IN FLIGHT/);
  assert.match(a.text('.said'), /look first whether it arrived/);
  assert.equal(kept(a, 'underWay'), '[]');
  next.heard({ type: 'removed' });
  end(undefined);
  await wait();
});

test('phone app: the first message of a new chat that didn’t arrive is found when the chat has its conversation', async (t) => {
  const a = await app(t);
  a.answers.newChat = () => ({ window: 'w1', chat: 'c9' });
  a.$('[aria-label="New chat in shop"]').click();
  await wait();
  await a.says({ type: 'ready' });
  let fail!: (err: Error) => void;
  a.answers.do = () => new Promise((_, reject) => (fail = reject));
  await a.says({ type: 'send', text: 'FIRST' });
  a.button('Other').click();
  fail(new Error('Your Mac doesn’t answer. That may have arrived all the same'));
  await wait();
  a.heard({ type: 'list', projects: [{ ...SHOP, chats: [{ ...CHAT, chat: 'c9', session: 's9', title: 'Nine' }, SHOP.chats[1]] }] });
  a.shown.length = 0;
  a.button('Nine').click();
  await a.says({ type: 'ready' });
  assert.ok(
    a.shown.some((e) => e.type === 'setInput' && e.text === 'FIRST'),
    kept(a),
  );
});

test('phone app: a message that fails while the phone is locked is kept, before iOS ends the page', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  let fail!: (err: Error) => void;
  a.answers.do = () => new Promise((_, reject) => (fail = reject));
  await a.says({ type: 'send', text: 'LOCKED' });
  a.types('and more');
  a.document.dispatchEvent(new a.window.Event('visibilitychange'));
  fail(new Error('Your Mac doesn’t answer.'));
  await wait();
  assert.equal(JSON.parse(kept(a)).s1, 'and more\n\nLOCKED');
});

test('phone app: a first message that fails late is not hidden by what was typed after it', async (t) => {
  const a = await app(t);
  a.answers.newChat = () => ({ window: 'w1', chat: 'c9' });
  a.$('[aria-label="New chat in shop"]').click();
  await wait();
  await a.says({ type: 'ready' });
  let fail!: (err: Error) => void;
  a.answers.do = () => new Promise((_, reject) => (fail = reject));
  await a.says({ type: 'send', text: 'FAILED' });
  a.button('Other').click();
  a.heard({ type: 'list', projects: [{ ...SHOP, chats: [{ ...CHAT, chat: 'c9', session: 's9', title: 'Nine' }, SHOP.chats[1]] }] });
  a.button('Nine').click();
  await a.says({ type: 'ready' });
  a.types('typed later');
  a.button('Other').click();
  fail(new Error('Your Mac doesn’t answer.'));
  await wait();
  a.shown.length = 0;
  a.button('Nine').click();
  await a.says({ type: 'ready' });
  const input = a.shown.find((e) => e.type === 'setInput');
  assert.ok(input?.type === 'setInput' && input.text.includes('FAILED') && input.text.includes('typed later'));
});

test('phone app: a page that didn’t come is loaded again soon, also after many short connections', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const a = await app(t);
  a.$('.row').click();
  let loads = 0;
  Object.defineProperty(a.$('iframe'), 'src', {
    set() {
      loads++;
    },
  });
  for (let i = 0; i < 6; i++) {
    a.connected(false);
    t.mock.timers.tick(5000);
    a.connected(true);
  }
  assert.equal(loads, 6);
  for (let n = 0; n < 12; n++) t.mock.timers.tick(1000);
  assert.equal(loads, 7);
  // Each one gets longer than the one before, but not much more than a minute.
  for (let n = 0; n < 10 * 60; n++) t.mock.timers.tick(1000);
  assert.ok(loads > 14 && loads < 20, String(loads));
});
