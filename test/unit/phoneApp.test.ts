import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import type { FromPhone, PhoneChat, PhoneProject, ToPhone } from '@antiphon/shared/phone/messages';

// The phone's list and what is around a chat, in a simulated browser. test/desktop/phone.test.ts has the real one.

const CHAT: PhoneChat = { window: 'w1', chat: 'c1', session: 's1', title: 'Fix the cart', agent: 'Claude', model: 'Opus', state: 'you' };
const SHOP: PhoneProject = {
  name: 'shop',
  folder: '~/work/shop',
  window: 'w1',
  app: 'VS Code',
  chats: [CHAT, { ...CHAT, chat: 'c2', session: 's2', title: 'Other', state: '' }],
  runs: [
    { window: 'w1', id: 'r1', workflow: 'ship', title: 'Ship it', state: 'working', steps: ['Plan', 'Build'], at: 1 },
    { window: 'w1', id: 'r2', workflow: 'ship', title: 'Old', state: 'suspended' },
  ],
};
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function app(t: TestContext) {
  const dom = new JSDOM('<!doctype html><html data-app="Antiphon"><body><main id="app"></main></body></html>', { url: 'https://my-mac.ts.net:47610/' });
  const { window } = dom;
  const wanted = { window, document: window.document, history: window.history, location: window.location, localStorage: window.localStorage };
  const was = Object.keys(wanted).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(wanted)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.scrollTo = () => {};
  t.after(() => {
    heard({ type: 'removed' });
    window.close();
    for (const [name, before] of was)
      if (before) Object.defineProperty(globalThis, name, before);
      else delete (globalThis as Record<string, unknown>)[name];
  });
  const { openApp } = await import('../../apps/phone/src/app');
  let heard!: (m: ToPhone) => void;
  let connected!: (is: boolean) => void;
  const did: FromPhone[] = [];
  /** What the Mac answers, by the type of the message. */
  const answers: Record<string, () => unknown> = {};
  let removed = 0;
  openApp(
    () => removed++,
    (on) => {
      [heard, connected] = [(m) => on.heard(m), (is) => on.connected(is)];
      return { do: async (what) => (did.push(what), answers[what.type]?.()) };
    },
  );
  connected(true);
  heard({ type: 'hello', line: 'l', version: 1, mac: 'My Mac', device: 'iPhone', mayAllow: false });
  heard({ type: 'list', projects: [SHOP] });
  const { document } = window;
  const $ = (q: string): any => document.querySelector(q);
  const button = (text: string): any => [...document.querySelectorAll('button')].find((b: any) => b.textContent.includes(text));
  const shown: PanelEvent[] = [];
  /** The page of the chat in the frame says this. */
  const says = async (command: object) => {
    const { contentWindow } = $('iframe');
    contentWindow.postMessage = (e: PanelEvent) => shown.push(e);
    window.dispatchEvent(new window.MessageEvent('message', { data: command, origin: window.location.origin, source: contentWindow }));
    await wait();
  };
  const text = (q = 'body') => $(q)?.textContent ?? '';
  return { window, document, $, button, says, shown, did, answers, heard, connected, text, removed: () => removed };
}

test('phone app: the list has the projects with their chats and runs, and starts new ones', async (t) => {
  const a = await app(t);
  assert.match(a.text('.state'), /Connected to My Mac/);
  assert.match(a.text('.row'), /Fix the cartClaude · waits for you/);
  assert.ok(a.$('.row .dot.you'));
  assert.match(a.text('.run'), /Ship itship · Works · Step 2 of 2: Build/);
  a.answers.resume = () => 'It goes on in shop.';
  a.button('Resume').click();
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'resume', window: 'w1', run: 'r2' });
  assert.match(a.text('.said'), /It goes on in shop/);
  a.answers.newProject = () => {
    throw new Error('Trust ~/workspace first');
  };
  a.$('.newProject input').value = 'cafe';
  a.button('Make it').click();
  await wait();
  assert.match(a.text('.said'), /Trust ~\/workspace first/);
  assert.equal(a.button('Make it').disabled, false);
  a.answers.newChat = () => ({ window: 'w1', chat: 'c9' });
  a.$('[aria-label="New chat in shop"]').click();
  await wait();
  assert.ok(a.$('iframe') && a.document.body.classList.contains('inChat'));
  await a.says({ type: 'ready' });
  assert.deepEqual(a.did.at(-1), { type: 'open', chat: { window: 'w1', chat: 'c9' } });
  a.connected(false);
  assert.match(a.text('.state') + a.text('.news'), /isn’t there now.*isn’t there now/);
  a.connected(true);
  assert.equal(a.$('.news').hidden, true);
  a.heard({ type: 'list', projects: [] });
  assert.match(a.text('.list'), /No project is open/);
});

test('phone app: what the Mac doesn’t take comes back into the box, and links open outside', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  // Before it listens, there is nobody to tell.
  a.heard({ type: 'event', chat: CHAT, event: { type: 'info', text: 'early' } });
  await a.says({ type: 'ready' });
  a.heard({ type: 'open', chat: CHAT, agent: 'claude', session: 's1' });
  a.heard({ type: 'event', chat: { window: 'w1', chat: 'c2' }, event: { type: 'info', text: 'of another chat' } });
  a.heard({ type: 'event', chat: CHAT, event: { type: 'info', text: 'of this one' } });
  assert.deepEqual(
    a.shown.flatMap((e) => (e.type === 'info' ? [e.text] : [])),
    ['of this one'],
  );
  assert.ok(a.shown.some((e) => e.type === 'clear'));
  a.answers.do = () => {
    throw new Error('Your Mac doesn’t answer.');
  };
  await a.says({ type: 'send', text: 'Do it' });
  assert.deepEqual(a.shown.slice(-2), [
    { type: 'error', text: 'Your Mac doesn’t answer.' },
    { type: 'setInput', text: 'Do it', adds: true },
  ]);
  const { length } = a.did;
  await a.says({ type: 'focus' });
  assert.equal(a.did.length, length);
  const opened: string[] = [];
  a.window.open = (url: string) => void opened.push(url);
  await a.says({ openLink: 'https://example.com/' });
  await a.says({ openLink: 'javascript:alert(1)' });
  assert.deepEqual(opened, ['https://example.com/']);
  // Somebody else can't say anything.
  a.window.dispatchEvent(new a.window.MessageEvent('message', { data: { type: 'send', text: 'x' }, origin: a.window.location.origin, source: a.window }));
  assert.equal(a.did.length, length);
});

test('phone app: a chat that moves to another window is found again, and one that was closed can be opened again', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  a.heard({ type: 'open', chat: CHAT, agent: 'claude', session: 's1' });
  a.heard({ type: 'list', projects: [{ ...SHOP, chats: [] }] });
  a.heard({ type: 'closed', chat: CHAT, why: 'It was closed on your Mac.', soon: true });
  assert.match(a.text('.news'), /Looking for it in another window/);
  const there = { ...CHAT, window: 'w2', chat: 'c7' };
  a.heard({ type: 'list', projects: [{ ...SHOP, window: 'w2', chats: [there] }] });
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'open', chat: { window: 'w2', chat: 'c7' } });
  a.heard({ type: 'open', chat: there, agent: 'claude', session: 's1' });
  assert.equal(a.$('.news').hidden, true);
  await a.says({ type: 'interrupt' });
  assert.deepEqual(a.did.at(-1), { type: 'do', chat: { window: 'w2', chat: 'c7' }, command: { type: 'interrupt' } });
  a.heard({ type: 'closed', chat: there, why: 'Too many chats are open here.' });
  assert.match(a.text('.news'), /Too many chats/);
  a.button('Open again').click();
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'open', chat: { window: 'w2', chat: 'c7' } });
  // Another chat takes its place, and the Mac needn't tell of this one any more.
  a.heard({ type: 'list', projects: [SHOP] });
  a.button('Other').click();
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'leave', chat: { window: 'w2', chat: 'c7' } });
  assert.equal(a.document.querySelectorAll('iframe').length, 1);
  assert.equal(a.text('.title'), 'Other');
  a.heard({ type: 'removed' });
  assert.equal(a.removed(), 1);
});

test('phone app: a message that doesn’t arrive after the user went to another chat is in the box of its chat', async (t) => {
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  let fail!: (err: Error) => void;
  a.answers.do = () => new Promise((_, reject) => (fail = reject));
  await a.says({ type: 'send', text: 'KEEP THIS' });
  a.button('Other').click();
  await wait();
  // Or the Mac would refuse it, because the chat isn't open there any more.
  assert.ok(!a.did.some((d) => d.type === 'leave'));
  fail(new Error('Your Mac doesn’t answer.'));
  await wait();
  assert.deepEqual(a.did.at(-1), { type: 'leave', chat: { window: 'w1', chat: 'c1' } });
  assert.match(a.text('.said'), /“Fix the cart” didn’t get your message, so it is in its box again/);
  a.shown.length = 0;
  a.button('Fix the cart').click();
  await a.says({ type: 'ready' });
  assert.ok(a.shown.some((e) => e.type === 'setInput' && e.text === 'KEEP THIS'));
});

test('phone app: a page that could not come through a tunnel is loaded again', async (t) => {
  const a = await app(t);
  a.connected(false);
  a.$('.row').click();
  const loads: string[] = [];
  Object.defineProperty(a.$('iframe'), 'src', {
    set(url: string) {
      loads.push(url);
    },
  });
  a.connected(true);
  a.button('Fix the cart').click();
  assert.deepEqual(loads, ['/chat.html', '/chat.html']);
  await a.says({ type: 'ready' });
  a.connected(false);
  a.connected(true);
  assert.equal(loads.length, 2, 'one that is there stays');
  // A chat that was closed still says so after a tunnel, and a tap in the list opens it again.
  a.heard({ type: 'closed', chat: CHAT, why: 'Gone.' });
  a.connected(false);
  a.connected(true);
  assert.match(a.text('.news'), /Gone\./);
  const { length } = a.did;
  a.button('Fix the cart').click();
  assert.deepEqual(a.did.slice(length), [{ type: 'open', chat: { window: 'w1', chat: 'c1' } }]);
});

test('phone app: a chat that is still closed is asked for once a second and not for ever, and + makes one chat', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const a = await app(t);
  a.$('.row').click();
  await a.says({ type: 'ready' });
  const { length } = a.did;
  a.answers.open = () => a.heard({ type: 'closed', chat: CHAT, why: 'It was closed on your Mac.', soon: true });
  a.heard({ type: 'closed', chat: CHAT, why: 'It was closed on your Mac.', soon: true });
  for (let s = 0; s < 40; s++) {
    t.mock.timers.tick(1000);
    a.heard({ type: 'list', projects: [SHOP] });
  }
  const tries = a.did.length - length;
  assert.ok(tries > 20 && tries < 35, String(tries));
  assert.match(a.text('.news'), /It was closed on your Mac/);
  a.answers.newChat = () => new Promise(() => {});
  a.$('[aria-label="New chat in shop"]').click();
  a.heard({ type: 'list', projects: [SHOP] });
  assert.equal(a.$('[aria-label="New chat in shop"]').disabled, true);
});
