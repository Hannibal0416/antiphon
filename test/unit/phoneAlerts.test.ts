import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ToPhone } from '@antiphon/shared/phone/messages';
import { app, CHAT, KEY, SHOP, wait } from '../helpers/phoneApp';
import { door } from '../helpers/phone';
import { phone } from '../helpers/phonePage';
import { until } from '../helpers/window';

// Alerts on the phone's side: turning them on, what the user has in front, and what a tap on one does.

const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'base64url')).buffer;

/** What a browser has for alerts. */
function pushes() {
  const heard = new Map<string, (e: object) => void>();
  const it = { permission: 'default', answer: 'granted', asked: 0, n: 0, sub: null as null | { endpoint: string }, heard };
  const pushManager = {
    getSubscription: async () => it.sub,
    subscribe: async ({ applicationServerKey }: { applicationServerKey: string }) =>
      (it.sub = {
        endpoint: `https://web.push.apple.com/${++it.n}`,
        options: { applicationServerKey: bytes(applicationServerKey) },
        getKey: (name: string) => bytes(name === 'auth' ? 'QUFB' : 'QkJC'),
        unsubscribe: async () => ((it.sub = null), true),
      } as unknown as { endpoint: string }),
  };
  const registration = { pushManager };
  const serviceWorker = {
    register: async () => registration,
    ready: Promise.resolve(registration),
    getRegistration: async () => registration,
    addEventListener: (type: string, f: (e: object) => void) => void heard.set(type, f),
    removeEventListener: (type: string) => void heard.delete(type),
  };
  const Notification = {
    get permission() {
      return it.permission;
    },
    requestPermission: async () => (it.asked++, (it.permission = it.answer)),
  };
  return { ...it, it, more: { Notification, navigator: { serviceWorker, userAgent: 'iPhone', standalone: true } } };
}

async function ready(t: Parameters<typeof app>[0], isWide = false) {
  const p = pushes();
  const a = await app(t, { more: p.more, isWide });
  Object.assign(a.window, { PushManager: class {}, Notification: p.more.Notification });
  const now = (to?: string) => a.heard({ type: 'may', mayAllow: false, alerts: { key: KEY, ...(to && { to }) } });
  now();
  return { ...a, push: p.it, now, alerts: () => a.did.filter((d) => d.type === 'alerts') };
}

test('phone alerts: the user turns them on and off here, and a new address is sent when the old one counts no more', async (t) => {
  const a = await ready(t);
  assert.equal(a.push.asked, 0, 'nothing is asked before a tap');
  a.button('Alert me here').click();
  assert.equal(a.push.asked, 1, 'right in the tap, or iOS doesn’t ask');
  await wait();
  assert.deepEqual(a.alerts(), [{ type: 'alerts', to: { endpoint: 'https://web.push.apple.com/1', key: 'QkJC', secret: 'QUFB' }, isNew: true }]);
  a.now('https://web.push.apple.com/1');
  await wait();
  assert.equal(a.alerts().length, 1);
  assert.match(a.text('.alerts'), /Your Mac alerts you here/);
  // The service said that this one is gone.
  a.now();
  await wait();
  assert.deepEqual(a.alerts()[1], { type: 'alerts', to: { endpoint: 'https://web.push.apple.com/2', key: 'QkJC', secret: 'QUFB' } });
  a.now('https://web.push.apple.com/2');
  a.button('Turn alerts off').click();
  await wait();
  a.now();
  await wait();
  assert.deepEqual(a.alerts().slice(2), [{ type: 'alerts', to: null }]);
  assert.equal(a.push.sub, null);
  assert.ok(a.button('Alert me here'));
});

test('phone alerts: turned off without the Mac, nothing comes any more, and the Mac hears of it later', async (t) => {
  const a = await ready(t);
  a.button('Alert me here').click();
  await wait();
  a.now('https://web.push.apple.com/1');
  a.answers.alerts = () => Promise.reject(new Error('Your Mac doesn’t answer.'));
  a.button('Turn alerts off').click();
  await wait();
  assert.equal(a.push.sub, null);
  assert.ok(a.button('Alert me here'));
  delete a.answers.alerts;
  const { length } = a.alerts();
  a.now('https://web.push.apple.com/1');
  await wait();
  assert.deepEqual(a.alerts().slice(length), [{ type: 'alerts', to: null }]);
});

test('phone alerts: the page says how it is, also when the browser or the way to the Mac failed on the way', async (t) => {
  const a = await ready(t);
  // The Mac has the address, but its answer was lost.
  a.answers.alerts = () => Promise.reject(new Error('Your Mac doesn’t answer.'));
  a.button('Alert me here').click();
  await wait();
  a.now('https://web.push.apple.com/1');
  await wait();
  assert.ok(a.button('Turn alerts off'));
  // The browser doesn’t let go of the address, so the Mac has to.
  delete a.answers.alerts;
  Object.assign(a.push.sub!, { unsubscribe: () => Promise.reject(new Error('no')) });
  a.button('Turn alerts off').click();
  await wait();
  assert.deepEqual(a.alerts().at(-1), { type: 'alerts', to: null });
  a.now();
  await wait();
  assert.ok(a.button('Alert me here'));
});

test('phone alerts: two pages of one browser agree', async (t) => {
  const a = await ready(t);
  const { AlertsPart } = await import('../../apps/phone/src/alerts');
  let to: string | undefined;
  let count = 0;
  const parts: InstanceType<typeof AlertsPart>[] = [];
  const say = () => parts.forEach((p) => p.heard({ key: KEY, ...(to && { to }) }));
  const mac = {
    do: async (what: { to?: { endpoint: string } | null }) => {
      if (++count > 20) return undefined;
      to = what.to?.endpoint;
      // Both hear it.
      setTimeout(say, 1);
      return undefined;
    },
  };
  for (let i = 0; i < 2; i++) parts.push(new AlertsPart(mac as never));
  say();
  const press = (n: number) => parts[n].element.querySelector('button')!.click();
  press(1);
  await wait(60);
  assert.deepEqual([count, !!to], [1, true]);
  a.window.dispatchEvent(new a.window.Event('storage'));
  assert.match(parts[0].element.textContent!, /Turn alerts off/);
  press(0);
  await wait(60);
  assert.deepEqual([count, to, a.push.sub], [2, undefined, null]);
  assert.match(parts[1].element.textContent!, /Alert me here/);
  for (const p of parts) p.end();
});

test('phone alerts: it mends itself when the Mac has a new key, or the browser lost its address', async (t) => {
  const a = await ready(t);
  a.button('Alert me here').click();
  await wait();
  a.now('https://web.push.apple.com/1');
  a.heard({ type: 'may', mayAllow: false, alerts: { key: 'CKey', to: 'https://web.push.apple.com/1' } });
  await wait();
  assert.match(JSON.stringify(a.alerts().at(-1)), /apple.com\/2/);
  a.heard({ type: 'may', mayAllow: false, alerts: { key: 'CKey', to: 'https://web.push.apple.com/2' } });
  await wait();
  assert.equal(a.alerts().length, 2);
  a.push.sub = null;
  a.heard({ type: 'may', mayAllow: true, alerts: { key: 'CKey', to: 'https://web.push.apple.com/2' } });
  await wait();
  assert.match(JSON.stringify(a.alerts().at(-1)), /apple.com\/3/);
});

test('phone alerts: a no of the user counts, and what goes wrong is said', async (t) => {
  const a = await ready(t);
  a.push.answer = 'default';
  a.button('Alert me here').click();
  await wait();
  assert.equal(a.alerts().length, 0);
  a.push.answer = 'granted';
  a.answers.alerts = () => Promise.reject(new Error('Your Mac doesn’t answer.'));
  a.button('Alert me here').click();
  await wait();
  assert.match(a.text('.alerts'), /Your Mac doesn’t answer/);
  a.push.permission = 'denied';
  a.now();
  assert.match(a.text('.alerts'), /off in the settings of this device/);
});

test('phone alerts: the Mac is told what the user has in front, so that none comes about that', async (t) => {
  const a = await ready(t);
  assert.equal(a.saw.at(-1), 'list');
  a.$('.row').click();
  assert.deepEqual(a.saw.at(-1), { window: 'w1', chat: 'c1' });
  Object.defineProperty(a.document, 'hidden', { value: true, configurable: true });
  a.document.dispatchEvent(new a.window.Event('visibilitychange'));
  assert.equal(a.saw.at(-1), null);
});

test('phone alerts: the Mac hears it at once when the connection is back', async (t) => {
  const a = await ready(t);
  a.connected(false);
  a.saw.length = 0;
  a.heard({ type: 'hello', line: 'l2', version: 1, mac: 'My Mac', device: 'iPhone', mayAllow: false, alerts: { key: KEY } });
  a.connected(true);
  assert.deepEqual(a.saw, ['list']);
});

test('phone alerts: an iPad has the list in front, too', async (t) => {
  const a = await ready(t, true);
  a.$('.row').click();
  assert.equal(a.saw.at(-1), 'list');
});

test('phone alerts: a tap on one opens its chat, also in another window by now, and says so if it is closed', async (t) => {
  const a = await ready(t);
  const tap = (chat: object) => a.push.heard.get('message')!({ data: { openChat: chat } });
  tap({ window: 'w1', chat: 'c2' });
  assert.equal(a.text('.title'), 'Other');
  a.heard({ type: 'list', projects: [{ ...SHOP, chats: [{ ...CHAT, window: 'w7', chat: 'c7' }] }] });
  tap({ window: 'w1', chat: 'c1', session: 's1' });
  assert.equal(a.text('.title'), 'Fix the cart');
  assert.deepEqual(a.saw.at(-1), { window: 'w7', chat: 'c7' });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  tap({ window: 'w1', chat: 'gone' });
  assert.equal(a.text('.said'), '');
  t.mock.timers.tick(9000);
  a.heard({ type: 'list', projects: [SHOP] });
  assert.match(a.text('.said'), /isn’t open on your Mac any more/);
});

test('phone alerts: one that opens the page leads to its chat', async (t) => {
  const a = await app(t, { first: { window: 'w1', chat: 'c2' } });
  assert.equal(a.text('.title'), 'Other');
});

const SHIP_ROW = SHOP.runs[0];

test('phone alerts: a tap on one of a run opens its page, also one that the list no longer has', async (t) => {
  const a = await ready(t);
  const tap = (run: object) => a.push.heard.get('message')!({ data: { openRun: run } });
  a.heard({ type: 'list', projects: [{ ...SHOP, runs: [{ ...SHIP_ROW, window: 'w7' }] }] });
  // It moved to another window of the Mac since the alert.
  tap({ window: 'w1', run: SHIP_ROW.id });
  assert.equal(a.text('.title'), SHIP_ROW.title);
  assert.deepEqual(a.did.at(-1), { type: 'open', run: { window: 'w7', run: SHIP_ROW.id } });
  tap({ window: 'w1', run: 'finished' });
  assert.ok(a.$('.runPage'));
  assert.deepEqual(a.did.at(-1), { type: 'open', run: { window: 'w1', run: 'finished' } });
});

test('phone alerts: an alert of a run that opens the page leads to the run', async (t) => {
  const a = await app(t, { first: { window: 'w1', run: 'r1' } });
  a.heard({ type: 'list', projects: [SHOP] });
  assert.ok(a.$('.runPage'));
  assert.deepEqual(a.did.at(-1), { type: 'open', run: { window: 'w1', run: 'r1' } });
});

test('phone alerts: the worker shows each one, and a tap goes to the page or opens it', async (t) => {
  const on: Record<string, (e: object) => void> = {};
  const shown: [string, Record<string, unknown>][] = [];
  const pages: { url: string; got: unknown[]; isFront?: boolean; focus(): Promise<void>; postMessage(m: unknown): void }[] = [];
  const opened: string[] = [];
  const pretend: Record<string, unknown> = {
    addEventListener: (type: string, f: (e: object) => void) => void (on[type] = f),
    registration: { showNotification: async (title: string, o: Record<string, unknown>) => void shown.push([title, o]) },
    clients: { matchAll: async () => pages, openWindow: async (url: string) => void opened.push(url), claim: async () => {} },
    skipWaiting: async () => {},
  };
  Object.assign(globalThis, pretend);
  t.after(() => {
    for (const name of Object.keys(pretend)) delete (globalThis as Record<string, unknown>)[name];
  });
  await import('../../apps/phone/src/worker');
  const chat = { window: 'w1', chat: 'c1', session: 's1' };
  const does = async (type: string, e: object) => {
    let work: unknown;
    on[type]({ ...e, waitUntil: (w: unknown) => (work = w) });
    await work;
  };
  await does('push', { data: { json: () => ({ title: 'Fix the cart', body: 'It waits.', tag: 'x', chat }) } });
  assert.equal(shown[0][0], 'Fix the cart');
  assert.deepEqual([shown[0][1].body, shown[0][1].tag, shown[0][1].data], ['It waits.', 'x', chat]);
  await does('push', { data: null });
  assert.equal(shown[1][0], 'Antiphon', 'iOS takes the permission away from an app that shows nothing');
  const notification = { data: chat, close: () => {} };
  await does('notificationclick', { notification });
  assert.deepEqual(JSON.parse(decodeURIComponent(/^\/#chat=(.+)$/.exec(opened[0])![1])), chat);
  const page = (url: string) => {
    const p = { url, got: [] as unknown[], isFront: false, focus: async () => void (p.isFront = true), postMessage: (m: unknown) => void p.got.push(m) };
    pages.push(p);
    return p;
  };
  const [frame, whole] = [page('https://my-mac.ts.net:47610/chat.html'), page('https://my-mac.ts.net:47610/')];
  await does('notificationclick', { notification });
  assert.deepEqual([frame.got, whole.got, whole.isFront, opened.length], [[], [{ openChat: chat }], true, 1]);
  // Of a run without a chat.
  const run = { window: 'w1', run: 'r1' };
  await does('push', { data: { json: () => ({ title: 'Fix the cart', body: 'It waits.', tag: 'y', run }) } });
  assert.deepEqual(shown[2][1].data, run);
  const ofRun = { notification: { data: run, close: () => {} } };
  await does('notificationclick', ofRun);
  assert.deepEqual(whole.got.at(-1), { openRun: run });
  pages.length = 0;
  await does('notificationclick', ofRun);
  assert.deepEqual(JSON.parse(decodeURIComponent(/^\/#run=(.+)$/.exec(opened.at(-1)!)![1])), run);
});

test('phone alerts: with the real door, the phone gives its address, and gets the first one at once', async (t) => {
  const p = await phone(t);
  const own = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = (async (url: string, o: RequestInit) => (url.startsWith('https://') ? (sent.push(url), new Response('', { status: 201 })) : own(url, o))) as typeof fetch;
  const last = () => p.got.filter((m): m is ToPhone & { type: 'hello' | 'may' } => m.type === 'hello' || m.type === 'may').at(-1)!.alerts;
  await until(() => p.there.length, 'the line');
  assert.equal(Buffer.from(last().key, 'base64url').length, 65);
  assert.equal(last().to, undefined);
  const to = { endpoint: 'https://web.push.apple.com/me', key: last().key, secret: 'AAAAAAAAAAAAAAAAAAAAAA' };
  await assert.rejects(p.mac.do({ type: 'alerts', to: { ...to, endpoint: 'https://evil.com/x' } }), /can’t send alerts to this browser/);
  await p.mac.do({ type: 'alerts', to, isNew: true });
  await until(() => sent.length, 'the first alert');
  assert.deepEqual(sent, [to.endpoint]);
  await until(() => last().to === to.endpoint, 'the phone knows');
  const [device] = (await p.view()).devices;
  assert.equal(device.alerts, true);
  assert.ok(!JSON.stringify(device).includes('push.apple'));
  await p.mac.do({ type: 'sees', what: 'list' });
  await p.mac.do({ type: 'alerts', to: null });
  await until(() => last().to === undefined, 'they are off');
  assert.equal((await p.view()).devices[0].alerts, undefined);
});

test('phone alerts: the worker is served like the page', async (t) => {
  const w = await door(t);
  const p = await w.turnOn();
  assert.equal((await p.ask('GET', '/sw.js')).status, 200);
});
