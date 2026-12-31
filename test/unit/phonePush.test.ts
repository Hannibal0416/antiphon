import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { LiveChat, LiveRun, LiveWindow } from '../../libs/core/src/live/registry';
import { Alerts, type AlertsOptions } from '../../libs/core/src/phone/alerts';
import { Devices } from '../../libs/core/src/phone/devices';
import { addressFrom, encrypted, Push } from '../../libs/core/src/phone/push';

// The alerts for the user's phone, up to the service of its browser, which is pretended.

const from64 = (text: string) => Buffer.from(text, 'base64url');
const wait = () => new Promise((r) => setTimeout(r, 5));

/** A browser that takes alerts, and what it makes of them. */
function browser(name = 'a') {
  const mine = createECDH('prime256v1');
  const secret = randomBytes(16);
  const to = { endpoint: `https://web.push.apple.com/${name}`, key: mine.generateKeys().toString('base64url'), secret: secret.toString('base64url') };
  const read = (body: Uint8Array) => {
    const all = Buffer.from(body);
    const [salt, theirs, rest] = [all.subarray(0, 16), all.subarray(21, 86), all.subarray(86)];
    const derive = (key: Uint8Array, by: Uint8Array, info: Uint8Array, n: number) => Buffer.from(hkdfSync('sha256', key, by, info, n));
    const shared = derive(mine.computeSecret(theirs), secret, Buffer.concat([Buffer.from('WebPush: info\0'), mine.getPublicKey(), theirs]), 32);
    const cipher = createDecipheriv('aes-128-gcm', derive(shared, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), derive(shared, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    cipher.setAuthTag(rest.subarray(-16));
    const text = Buffer.concat([cipher.update(rest.subarray(0, -16)), cipher.final()]);
    assert.equal(text.at(-1), 2);
    return JSON.parse(text.subarray(0, -1).toString());
  };
  return { to, read };
}

/** The service of the browser's maker. */
function service(t: TestContext) {
  const got: { url: string; headers: Record<string, string>; body: Uint8Array }[] = [];
  const it = { got, status: 201 };
  const was = globalThis.fetch;
  globalThis.fetch = (async (url: string, o: RequestInit) => (
    got.push({ url, headers: o.headers as Record<string, string>, body: o.body as Uint8Array }),
    new Response('', { status: it.status })
  )) as typeof fetch;
  t.after(() => (globalThis.fetch = was));
  return it;
}

const folder = (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('alerts: what is sent is encrypted as the standard has it', () => {
  // The example of RFC 8291, appendix A.
  const to = { endpoint: '', key: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', secret: 'BTBZMqHH6r4Tts7J_aSIgg' };
  const body = encrypted(to, 'When I grow up, I want to be a watermelon', { own: from64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), salt: from64('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(
    body.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
});

test('alerts: they go only to the services of the browsers, however a phone asks', () => {
  const { to } = browser();
  assert.deepEqual(addressFrom({ ...to, more: 1 }), to);
  assert.ok(addressFrom({ ...to, endpoint: 'https://fcm.googleapis.com/fcm/send/a:b-c_d' }));
  for (const endpoint of [
    'http://web.push.apple.com/a',
    'https://push.apple.com.evil.com/a',
    'https://evil.com/web.push.apple.com/a',
    'https://web.push.apple.com@evil.com/a',
    'https://web.push.apple.com:8443/a',
    'https://127.0.0.1/a',
    'https://web.push.apple.com/a\nb',
    '',
  ])
    assert.equal(addressFrom({ ...to, endpoint }), undefined, endpoint);
  for (const wrong of [null, {}, { ...to, key: 'AA' }, { ...to, secret: 'AA' }, { ...to, key: 7 }, { ...to, key: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url') }])
    assert.equal(addressFrom(wrong), undefined);
});

test('alerts: the service can check that they come from this Mac, and nobody else can send any', async (t) => {
  const [dir, it, phone] = [folder(t), service(t), browser()];
  const push = new Push(path.join(dir, 'push.json'));
  assert.equal(await push.send(phone.to, { title: 'Hi' }, { topic: 'x', keeps: 60 }), 'sent');
  const [{ url, headers, body }] = it.got;
  assert.equal(url, phone.to.endpoint);
  assert.deepEqual(phone.read(body), { title: 'Hi' });
  assert.equal(fs.statSync(path.join(dir, 'push.json')).mode & 0o777, 0o600);
  assert.equal(new Push(path.join(dir, 'push.json')).publicKey, push.publicKey, 'the same for all windows');
  const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec(headers.Authorization)!;
  assert.equal(key, push.publicKey);
  const [head, about, signature] = token.split('.');
  const point = from64(key);
  const [x, y] = [point.subarray(1, 33), point.subarray(33)].map((b) => b.toString('base64url'));
  assert.ok(verify('sha256', Buffer.from(`${head}.${about}`), { key: createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, from64(signature)));
  const { aud, exp } = JSON.parse(from64(about).toString());
  assert.equal(aud, 'https://web.push.apple.com');
  assert.ok(exp > Date.now() / 1000 && exp < Date.now() / 1000 + 24 * 60 * 60);
  it.status = 410;
  assert.equal(await push.send(phone.to, {}, { topic: 'x', keeps: 60 }), 'gone');
  it.status = 403;
  assert.deepEqual(await push.send(phone.to, {}, { topic: 'x', keeps: 60 }), { refused: 'web.push.apple.com answered 403: ' });
  it.status = 503;
  await assert.rejects(push.send(phone.to, {}, { topic: 'x', keeps: 60 }), /web.push.apple.com answered 503/);
});

/** What `LiveWindow` has of runs that ended. */
const ends = (w: LiveWindow, how: Record<string, string>) => Object.assign(w, { ended: how, runs: w.runs.filter((r) => !how[r.id]) });

/** A Mac with one phone and one window, whose time the test turns. */
function mac(t: TestContext) {
  const [dir, it] = [folder(t), service(t)];
  let now = 1_000_000_000;
  const devices = new Devices(dir, () => now);
  const add = (name: string) => {
    const keys = createECDH('prime256v1').generateKeys();
    const { id } = devices.add(devices.newCode().code, name, { x: keys.subarray(1, 33).toString('base64url'), y: keys.subarray(33).toString('base64url') })!;
    const b = browser(name);
    devices.alert(id, b.to);
    return { id, ...b };
  };
  const phone = add('one');
  const w: LiveWindow = { id: 'w1', pid: 1, app: 'Visual Studio Code', folder: '/work/shop', project: '', chats: [], runs: [] } as unknown as LiveWindow;
  const saw: Record<string, number> = {};
  const about: Parameters<AlertsOptions['sawAt']>[1][] = [];
  const problems: string[] = [];
  const make = () => new Alerts({ dir, devices, sawAt: (id, it) => (about.push(it), saw[id] ?? 0), problem: (text) => problems.push(text), now: () => now });
  let alerts = make();
  /** Every two seconds, as in the window with the door. */
  const goes = async (seconds: number, windows = () => [w]) => {
    for (let s = 0; s < seconds; s += 2) {
      now += 2000;
      alerts.look(windows());
      // What is sent comes back.
      await new Promise(setImmediate);
    }
    await wait();
  };
  const told = (p = phone) => it.got.filter((g) => g.url === p.to.endpoint).map((g) => p.read(g.body));
  const greet = (id: string) => alerts.greet(id);
  return { w, it, greet, devices, phone, add, saw, about, problems, goes, told, now: () => now, next: () => (alerts = make()), dir };
}
const chat = (more: Partial<LiveChat> = {}): LiveChat => ({ id: 'c1', title: 'Fix the cart', agent: 'Claude', model: '', busy: true, waiting: false, session: 's1', ...more });
const run = (more: Partial<LiveRun> = {}): LiveRun => ({ id: 'r1', workflow: 'ship', title: 'Ship it', state: 'working', agent: 'Claude', steps: ['Plan'], at: 0, ...more });

test('alerts: a question that waits is told once, and the next one of the same chat again', async (t) => {
  const m = mac(t);
  m.w.chats = [chat()];
  await m.goes(4);
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  await m.goes(4);
  assert.deepEqual(m.told(), [], 'one that is answered at once needs none');
  await m.goes(60);
  const [first] = m.told();
  assert.deepEqual({ ...first, tag: '' }, { title: 'Fix the cart', body: 'shop: Claude waits for your answer.', tag: '', chat: { window: 'w1', chat: 'c1', session: 's1' } });
  assert.equal(m.told().length, 1);
  // Another window goes on with the door.
  m.next();
  await m.goes(20);
  assert.equal(m.told().length, 1);
  m.w.chats = [chat({ waiting: true, ask: 2 })];
  await m.goes(20);
  assert.equal(m.told().length, 2);
  assert.equal(m.told()[1].tag, first.tag, 'it takes the place of the first');
});

test('alerts: what was there when they are turned on is no news, and what comes while they are off neither', async (t) => {
  const m = mac(t);
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  await m.goes(60);
  assert.equal(m.told().length, 0);
  m.devices.alert(m.phone.id, undefined);
  await m.goes(4);
  m.w.chats = [chat({ waiting: true, ask: 2 })];
  await m.goes(60);
  m.devices.alert(m.phone.id, m.phone.to);
  await m.goes(60);
  assert.equal(m.told().length, 0);
});

test('alerts: a run that has ended is told, but not one that the user stopped or whose window is closed', async (t) => {
  const m = mac(t);
  m.w.runs = [run(), run({ id: 'r2', title: 'Two' }), run({ id: 'r3', title: 'Three' }), run({ id: 'r4', title: 'Four' })];
  await m.goes(4);
  ends(m.w, { r1: 'done', r2: 'failed', r3: 'aborted' });
  await m.goes(20);
  assert.deepEqual(
    m
      .told()
      .map((a) => `${a.title}: ${a.body}`)
      .sort(),
    ['Ship it: shop: ship has finished.', 'Two: shop: ship has failed.'],
  );
  const { id } = m.w;
  m.w.id = 'other';
  await m.goes(20);
  m.w.id = id;
  assert.equal(m.told().length, 2);
});

test('alerts: the user who is at the Mac gets them later, and none for a run that ended before their eyes', async (t) => {
  const m = mac(t);
  m.w.chats = [chat()];
  m.w.runs = [run()];
  await m.goes(4);
  m.w.used = m.now();
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  ends(m.w, { r1: 'done' });
  await m.goes(10);
  m.w.used = m.now();
  await m.goes(14);
  assert.equal(m.told().length, 0);
  await m.goes(30);
  assert.deepEqual(
    m.told().map((a) => a.title),
    ['Fix the cart'],
  );
});

test('alerts: a phone that shows it gets none, one that was put away just before gets it a little later', async (t) => {
  const m = mac(t);
  const two = m.add('two');
  m.w.chats = [chat()];
  await m.goes(4);
  m.saw[m.phone.id] = m.saw[two.id] = m.now();
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  await m.goes(12);
  assert.deepEqual([m.told().length, m.told(two).length], [0, 0]);
  // The first one is still in the user's hand.
  m.saw[m.phone.id] = m.now();
  await m.goes(60);
  assert.deepEqual([m.told().length, m.told(two).length], [0, 1]);
});

test('alerts: a browser that wants no more is forgotten, but not its new address', async (t) => {
  const m = mac(t);
  m.w.chats = [chat()];
  await m.goes(4);
  m.it.status = 410;
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  await m.goes(20);
  assert.equal(m.devices.alertsTo(m.phone.id), undefined);
  assert.equal(m.devices.list()[0].alerts, undefined);
  const again = browser('again');
  m.devices.alert(m.phone.id, again.to);
  m.devices.alert(m.phone.id, undefined, m.phone.to.endpoint);
  assert.deepEqual(m.devices.alertsTo(m.phone.id), again.to);
  assert.ok(!JSON.stringify(m.devices.list()).includes('push.apple'), 'the pages on the Mac don’t get the address');
});

test('alerts: a run that waits in the background is told next to a chat that waits, and one with a chat only once', async (t) => {
  const m = mac(t);
  m.w.chats = [chat({ run: 'r1' }), chat({ id: 'c2', title: 'Other' })];
  m.w.runs = [run(), run({ id: 'r2', title: 'Alone' })];
  await m.goes(4);
  m.w.chats = [chat({ run: 'r1', waiting: true, ask: 1 }), chat({ id: 'c2', title: 'Other' })];
  m.w.runs = [run({ state: 'waiting' }), run({ id: 'r2', title: 'Alone', state: 'waiting' })];
  await m.goes(20);
  assert.deepEqual(
    m
      .told()
      .map((a) => a.title)
      .sort(),
    ['Alone', 'Fix the cart'],
  );
});

test('alerts: a run that stops on the way, such as to have a plan approved, is told with its chat', async (t) => {
  const m = mac(t);
  m.w.chats = [chat({ run: 'r1' })];
  m.w.runs = [run()];
  await m.goes(4);
  m.w.chats = [chat({ run: 'r1', busy: false })];
  m.w.runs = [run({ state: 'waiting' })];
  await m.goes(20);
  m.w.runs = [run()];
  await m.goes(4);
  m.w.chats = [chat({ busy: false })];
  ends(m.w, { r1: 'done' });
  await m.goes(20);
  assert.deepEqual(
    m.told().map((a) => [a.body, a.chat.chat]),
    [
      ['shop: ship waits for you.', 'c1'],
      ['shop: ship has finished.', 'c1'],
    ],
  );
});

test('alerts: without a network, it is tried until the phone has it, also by the next window', async (t) => {
  const m = mac(t);
  m.w.chats = [chat()];
  await m.goes(4);
  m.it.status = 500;
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  await m.goes(120);
  const { length } = m.told();
  assert.ok(length > 3 && length < 8, `${length} tries, with longer and longer pauses`);
  m.next();
  m.it.status = 201;
  await m.goes(60);
  assert.equal(m.told().length, length + 1);
  // And not one that was answered meanwhile.
  m.it.status = 500;
  m.w.chats = [chat({ waiting: true, ask: 2 })];
  await m.goes(12);
  m.w.chats = [chat()];
  m.it.got.length = 0;
  m.it.status = 201;
  await m.goes(600);
  assert.equal(m.told().length, 0);
});

test('alerts: a window that comes back later than the others after a sleep is no news', async (t) => {
  const m = mac(t);
  m.w.chats = [chat({ run: 'r1' })];
  m.w.runs = [run()];
  await m.goes(4);
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  await m.goes(20);
  assert.equal(m.told().length, 1);
  await m.goes(20, () => []);
  await m.goes(20);
  assert.equal(m.told().length, 1);
  ends(m.w, { r1: 'done' });
  await m.goes(20);
  assert.equal(m.told().length, 2, 'and its run is still known');
});

test('alerts: a phone that was put away right after the question came gets it', async (t) => {
  const m = mac(t);
  m.w.chats = [chat()];
  await m.goes(4);
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  await m.goes(2);
  m.saw[m.phone.id] = m.now() + 100;
  await m.goes(16);
  assert.equal(m.told().length, 0);
  await m.goes(10);
  assert.equal(m.told().length, 1);
});

test('alerts: a second phone doesn’t get what waited before it was turned on, and what one phone has isn’t sent to it again', async (t) => {
  const m = mac(t);
  m.w.chats = [chat()];
  await m.goes(4);
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  await m.goes(20);
  const two = m.add('two');
  m.greet(two.id);
  await m.goes(20);
  assert.deepEqual(
    m.told(two).map((a) => a.title),
    ['Alerts are on'],
  );
  m.next();
  m.w.chats = [chat({ waiting: true, ask: 2 })];
  await m.goes(20);
  assert.deepEqual([m.told().length, m.told(two).length], [2, 2]);
});

test('alerts: a broken note of what was told is begun anew', async (t) => {
  const m = mac(t);
  for (const broken of ['{}', '[]', 'null', '{"told":["x"],"runs":{}}', 'x']) {
    fs.writeFileSync(path.join(m.dir, 'told.json'), broken);
    m.w.chats = [chat({ waiting: true, ask: 1 })];
    await m.goes(20);
  }
  assert.equal(m.told().length, 0);
  m.w.chats = [chat({ waiting: true, ask: 2 })];
  await m.goes(20);
  assert.equal(m.told().length, 1);
});

test('alerts: the end of a run and a question in its chat don’t take each other’s place', async (t) => {
  const m = mac(t);
  m.w.chats = [chat({ run: 'r1' })];
  m.w.runs = [run()];
  await m.goes(4);
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  ends(m.w, { r1: 'done' });
  await m.goes(20);
  const [a, b] = m.told();
  assert.notEqual(a.tag, b.tag);
  assert.deepEqual([a.chat.chat, b.chat.chat], ['c1', 'c1']);
});

test('alerts: one that could not be sent isn’t sent after the user has seen it', async (t) => {
  const m = mac(t);
  m.w.runs = [run()];
  await m.goes(4);
  m.it.status = 500;
  ends(m.w, { r1: 'done' });
  await m.goes(20);
  m.w.used = m.now();
  m.it.got.length = 0;
  m.it.status = 201;
  await m.goes(600);
  assert.equal(m.told().length, 0);
});

test('alerts: a window that closes right after it sent one leaves a note for the next', async (t) => {
  const m = mac(t);
  m.w.chats = [chat()];
  await m.goes(4);
  m.w.chats = [chat({ waiting: true, ask: 1 })];
  while (!m.it.got.length) await m.goes(2);
  m.next();
  await m.goes(30);
  assert.equal(m.told().length, 1);
});

test('alerts: a run in the background that asks is told though it counts as working, with its page to open, and each question anew', async (t) => {
  const m = mac(t);
  const cart = { workflow: '/ship', title: 'Fix the cart' };
  m.w.runs = [run(cart)];
  await m.goes(4);
  m.w.runs = [run({ ...cart, ask: 1 })];
  await m.goes(20);
  const [first] = m.told();
  assert.deepEqual({ ...first, tag: '' }, { title: 'Fix the cart', body: 'shop: /ship waits for you.', tag: '', run: { window: 'w1', run: 'r1' } });
  assert.equal(m.told().length, 1);
  // Another question in the same step.
  m.w.runs = [run({ ...cart, ask: 2 })];
  await m.goes(20);
  assert.equal(m.told().length, 2);
  assert.equal(m.told()[1].tag, first.tag, 'it takes the place of the first');
});

test('alerts: a finished run opens its chat, or without one its page', async (t) => {
  const m = mac(t);
  m.w.chats = [chat({ run: 'r2' })];
  m.w.runs = [run(), run({ id: 'r2', title: 'Two' })];
  await m.goes(4);
  ends(m.w, { r1: 'done', r2: 'done' });
  await m.goes(20);
  const told = Object.fromEntries(m.told().map((a) => [a.title, a]));
  assert.deepEqual([told['Ship it'].run, told['Ship it'].chat], [{ window: 'w1', run: 'r1' }, undefined]);
  assert.deepEqual([told.Two.run, told.Two.chat?.chat], [undefined, 'c1']);
});

test('alerts: the Mac is asked about the run too, so that none comes while the phone shows its page', async (t) => {
  const m = mac(t);
  m.w.chats = [chat({ run: 'r2' })];
  m.w.runs = [run(), run({ id: 'r2' })];
  await m.goes(4);
  m.w.chats = [chat({ run: 'r2', waiting: true, ask: 1 })];
  m.w.runs = [run({ ask: 3 }), run({ id: 'r2', state: 'waiting' })];
  await m.goes(20);
  const asked = m.about.map((a) => `${a.chat?.chat ?? '-'} ${a.run?.run ?? '-'}`);
  assert.deepEqual([...new Set(asked)].sort(), ['- r1', 'c1 r2']);
});
