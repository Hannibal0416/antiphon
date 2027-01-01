import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { test } from 'node:test';
import { door, LOGIN, NAME, PretendPhone } from '../helpers/phone';
import { tool } from '../helpers/together';
import { steps, until } from '../helpers/window';

// Who gets in at the door for phones, and who doesn't.

test('phone: the door is closed until the user turns it on, and gone when they turn it off', async (t) => {
  const w = await door(t);
  assert.deepEqual(await w.view(), { on: false, ready: false, hasCode: false, devices: [] });
  assert.ok(!fs.existsSync(path.join(process.env.HOME!, '.antiphon/phone')), 'nothing is made before');
  await assert.rejects(w.add(), /door is just opening/);
  const p = await w.turnOn();
  const { ran } = w.tailscale.read();
  const [open, off] = [`serve --bg --https=${p.port} http://127.0.0.1:${p.port}`, `serve --https=${p.port} off`];
  assert.deepEqual(ran, [open, off, open], 'tried, and then again once the door has the port');
  assert.equal((await w.view()).url, `https://${NAME}:${p.port}/`);
  assert.equal((await p.ask('GET', '/')).status, 200);
  await w.hub.ask('phone.turn', { on: false });
  assert.deepEqual(w.tailscale.read().ran.at(-1), off);
  assert.deepEqual(w.tailscale.read().serve, { TCP: {}, Web: {} });
  await assert.rejects(p.ask('GET', '/'), /ECONNREFUSED/);
  assert.deepEqual(await w.view(), { on: false, ready: false, hasCode: false, devices: [] });
});

test('phone: it says what is missing at Tailscale and where to solve it, and leaves other entries of the user alone', async (t) => {
  const w = await door(t);
  const turn = async (on: boolean) => {
    const { problem, solve, on: isOn } = await w.hub.ask('phone.turn', { on });
    assert.equal(isOn, false);
    return { problem, solve };
  };
  w.tailscale.change((s) => (s.status.BackendState = 'Stopped'));
  assert.match((await turn(true)).problem, /Tailscale is off/);
  w.tailscale.change((s) => ((s.status.BackendState = 'Running'), (s.asks = 'https://login.tailscale.com/f/serve?node=n1')));
  assert.equal((await turn(true)).solve, 'https://login.tailscale.com/f/serve?node=n1');
  assert.equal((await w.view()).solve, 'https://login.tailscale.com/f/serve?node=n1', 'also for a page that is opened later');
  // Whose Mac is it? Otherwise everybody in the network would get to the page.
  w.tailscale.change((s) => (delete s.asks, (s.status.Self.Tags = ['tag:server'])));
  assert.match((await turn(true)).problem, /who this Mac belongs to/);
  w.tailscale.change((s) => (delete s.status.Self.Tags, (s.status.User = {})));
  assert.match((await turn(true)).problem, /who this Mac belongs to/);
  // The user has something of their own at the first port.
  const theirs = { TCP: { [w.first]: { HTTPS: true } }, Web: { [`${NAME}:${w.first}`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } };
  w.tailscale.change((s) => ((s.status.User = { 7: { LoginName: LOGIN } }), (s.serve = theirs)));
  const p = await w.turnOn();
  assert.notEqual(p.port, w.first);
  await w.hub.ask('phone.turn', { on: false });
  assert.deepEqual(w.tailscale.read().serve, theirs);
});

test('phone: a code adds one device, once, and the Mac keeps nothing that helps to get in', async (t) => {
  const w = await door(t);
  const p = await w.turnOn();
  const { code, url } = await w.add();
  assert.equal(url, `https://${NAME}:${p.port}/#${code}`);
  assert.match(code, /^[A-HJKMNP-TV-Z0-9]{10}$/);
  assert.equal((await p.pair('AAAAAAAAAA')).status, 403);
  assert.equal((await p.send('POST', '/api/pair', { code, name: 'x', key: { x: 'AA', y: 'AA' } })).status, 400);
  // As it is typed by hand.
  assert.equal((await p.pair(` ${code.slice(0, 5).toLowerCase()} ${code.slice(5).toLowerCase()}`)).status, 200);
  assert.equal((await new PretendPhone(p.port).pair(code)).status, 403, 'it counts once');
  assert.equal((await p.ask('GET', '/api/me')).body.device, 'iPhone');
  const dir = path.join(process.env.HOME!, '.antiphon/phone');
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const kept = path.join(dir, 'devices.json');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(kept, 'utf8'))[0].key), ['x', 'y'], 'only the public half');
  assert.equal(fs.statSync(kept).mode & 0o777, 0o600);
  // A second one of the same kind has another name, and none can put a link into a message on the Mac.
  await new PretendPhone(p.port).pair((await w.add()).code);
  await new PretendPhone(p.port).pair((await w.add()).code, '[Allow](command:antiphon.start)\n\u202e');
  assert.deepEqual(
    (await w.view()).devices.map((d) => [d.name, d.mayAllow]),
    [
      ['iPhone', false],
      ['iPhone 2', false],
      ['Allow command antiphon.start', false],
    ],
  );
  assert.match(w.app.shown().at(-2)!, /iPhone 2 can use your chats now/);
});

test('phone: one that missed the answer may ask again with its code, and is there once', async (t) => {
  const w = await door(t);
  const p = await w.turnOn();
  const { code } = await w.add();
  const first = await p.pair(code);
  const again = await p.pair(code);
  assert.deepEqual([first.status, again.status], [200, 200]);
  assert.equal(again.body.id, first.body.id);
  assert.equal((await w.view()).devices.length, 1);
  assert.equal(w.app.shown().filter((s) => /can use your chats now/.test(JSON.stringify(s))).length, 1);
  assert.equal((await new PretendPhone(p.port).pair(code)).status, 403);
});

test('phone: of several devices that use one code at the same moment, one gets in', async (t) => {
  const w = await door(t);
  const { port } = await w.turnOn();
  const { code } = await w.add();
  const all = await Promise.all(Array.from({ length: 8 }, () => new PretendPhone(port).pair(code)));
  assert.equal(all.filter((a) => a.status === 200).length, 1);
});

test('phone: a code ends after some wrong tries, when it is cancelled, and when there is a newer one', async (t) => {
  const w = await door(t);
  const p = await w.turnOn();
  let { code } = await w.add();
  assert.equal((await w.view()).hasCode, true);
  for (let i = 0; i < 10; i++) assert.equal((await p.pair(`WRONG${String(i).padStart(5, '0')}`)).status, 403);
  assert.equal((await w.view()).hasCode, false, 'the page of the Mac can say so');
  assert.equal((await p.pair(code)).status, 403);
  ({ code } = await w.add());
  await w.hub.ask('phone.cancel');
  assert.equal((await p.pair(code)).status, 403);
  ({ code } = await w.add());
  await w.add();
  assert.equal((await p.pair(code)).status, 403);
  assert.deepEqual((await w.view()).devices, []);
});

test('phone: whoever isn’t the user’s own device gets nothing', async (t) => {
  const w = await door(t);
  const p = await w.phone();
  const me = (more: Record<string, string | undefined>, url = '/api/me') => p.ask('GET', url, undefined, more).then((a) => a.status);
  assert.equal(await me({}), 200);
  // A page that made its own name lead to this Mac, or a program on the Mac.
  assert.equal(await me({ Host: 'evil.example' }), 421);
  assert.equal(await me({ Host: `127.0.0.1:${p.port}` }, '/'), 421);
  // The open internet, someone else in the network, or not through Tailscale at all.
  assert.equal(await me({ 'Tailscale-Funnel-Request': '?1' }, '/'), 403);
  assert.equal(await me({ 'Tailscale-User-Login': 'other@example.com' }, '/'), 403);
  assert.equal(await me({ 'Tailscale-User-Login': undefined }, '/'), 403);
  // Another page in the phone's browser.
  assert.equal(await me({ Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }), 403);
  assert.equal(await me({ 'Sec-Fetch-Site': 'same-site' }), 403);
  assert.equal((await p.ask('POST', '/api/do', { page: p.page, key: 'abcdefgh1', what: { type: 'resume' } }, { Origin: undefined })).status, 403);
  // Files next to the page, and odd addresses.
  for (const url of ['/../extension.js', '/%2e%2e/extension.js', '/..%2fextension.js', '/package.json', '/api', '/.env']) assert.equal(await me({}, url), 404, url);
  assert.equal(await me({}, '//'), 400);
  assert.equal((await p.ask('POST', '/api/do', 'x'.repeat(1_100_000))).status, 413);
  assert.equal((await p.ask('POST', '/api/do', '{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await p.ask('POST', '/api/do', '{')).status, 400);
  assert.equal((await p.ask('POST', '/api/do', { page: [[1]], key: 'abcdefgh1', what: {} })).status, 400);
});

test('phone: a request counts once, for what it says, at this door, and only with the key of that phone', async (t) => {
  const w = await door(t);
  const p = await w.phone();
  const say = (Antiphon: string | undefined, url = '/api/me', method = 'GET', body?: string) => p.send(method, url, body, { Antiphon }).then((a) => a.status);
  const good = p.signature('GET', '/api/me');
  assert.equal(await say(good), 200);
  assert.equal(await say(good), 401, 'the same one again');
  assert.equal(await say(undefined), 401);
  assert.equal(await say(p.signature('GET', '/api/stream?page=page-0001')), 401, 'for something else');
  assert.equal(await say(p.signature('POST', '/api/do', '{"a":1}'), '/api/do', 'POST', '{"a":2}'), 401, 'with another content');
  const [session, n, signature] = p.signature('GET', '/api/me').split('.');
  assert.equal(await say(`${session}.${Number(n) + 1}.${signature}`), 401, 'with another number');
  assert.equal(await say(`${session}.${n}.`), 401);
  // What a program that took the port can get a phone to sign: something of its own.
  assert.equal(await say(p.signature('GET', '/api/me', '', 99, { ...p.session!, challenge: 'its own' })), 401);
  // Another phone in the name of this one.
  const other = new PretendPhone(p.port);
  other.id = p.id;
  await other.signIn();
  assert.equal((await other.ask('GET', '/api/me')).status, 401);
  assert.equal((await p.send('POST', '/api/session', { id: 'nobody' })).status, 401);
  assert.equal((await p.ask('GET', '/api/me')).status, 200, 'this one still can');
});

test('phone: one that is removed is out at once, and its key counts no more', async (t) => {
  const w = await door(t);
  await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  await w.hub.ask('phone.remove', { id: (await w.view()).devices[0].id });
  await until(() => p.of('removed').length, 'it hears so');
  const answer = await p.do({ type: 'do', chat: ref, command: { type: 'interrupt' } });
  assert.deepEqual([answer.status, answer.body.why], [401, 'removed']);
  assert.equal((await p.send('POST', '/api/session', { id: p.id })).body.why, 'removed');
});

test('phone: a right that is taken away is gone also for what was on its way', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const [{ id: device }] = (await w.view()).devices;
  await w.hub.ask('phone.allow', { id: device, on: true });
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  await p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps({ tool }) } });
  await until(() => here.of('ask').at(-1)?.ask, 'the question');
  const { id } = here.of('ask').at(-1)!.ask!;
  const body = JSON.stringify({ page: p.page, key: 'prepared-1', what: { type: 'do', chat: ref, command: { type: 'answerPermission', id, answer: 'yes' } } });
  const headers = {
    Host: `${NAME}:${p.port}`,
    Origin: `https://${NAME}:${p.port}`,
    'Tailscale-User-Login': LOGIN,
    'Content-Type': 'application/json',
    'Content-Length': body.length,
    Antiphon: p.signature('POST', '/api/do', body),
  };
  const status = new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: p.port, method: 'POST', path: '/api/do', headers }, (res) => resolve(res.statusCode));
    req.flushHeaders();
    setTimeout(async () => {
      await w.hub.ask('phone.allow', { id: device, on: false });
      req.end(body);
    }, 100);
  });
  assert.equal(await status, 422);
  assert.ok(here.of('ask').at(-1)?.ask, 'it still waits');
});

test('phone: the picture for the Home Screen takes the code with it, and nothing else', async (t) => {
  const w = await door(t);
  const p = await w.turnOn();
  const start = async (query: string) => (await p.ask('GET', `/app.webmanifest${query}`)).body.start_url;
  assert.equal(await start('?code=ABCDE12345'), '/#ABCDE12345');
  assert.equal(await start(''), '/');
  assert.equal(await start('?code=%22%2F%2Fevil.example'), '/');
  const page = await p.ask('GET', '/');
  assert.match(String(page.headers['content-security-policy']), /default-src 'none'; script-src 'self'/);
  assert.equal((await p.ask('GET', '/icon-180.png')).headers['content-type'], 'image/png');
  assert.equal(w.tailscale.read().status.User[7].LoginName, LOGIN);
});

test('phone: the page of a chat is only for our own page, and can’t reach anything itself', async (t) => {
  const w = await door(t);
  const p = await w.turnOn();
  const chat = await p.ask('GET', '/chat.html');
  assert.equal(chat.status, 200);
  assert.match(String(chat.headers['content-security-policy']), /frame-ancestors 'self'/);
  assert.match(String((await p.ask('GET', '/')).headers['content-security-policy']), /frame-src 'self'.*frame-ancestors 'none'/);
  // Its own rules allow no connection at all: what it wants goes through the page around it.
  const [, rules] = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(chat.body) ?? [];
  assert.match(rules, /^default-src 'none'/);
  assert.doesNotMatch(rules, /connect-src/);
  assert.match(chat.body, /data-without="voice screen editor openFiles pages claudePanel trustPage mac phone awake finder browserWindow"/);
  for (const [, file] of chat.body.matchAll(/(?:href|src)="(\/[^"]+)"/g)) assert.equal((await p.ask('GET', file)).status, 200, file);
  // It isn't sent again as long as it is the same.
  const script = await p.ask('GET', '/panel.js');
  assert.equal((await p.ask('GET', '/panel.js', undefined, { 'If-None-Match': String(script.headers.etag) })).status, 304);
  for (const file of ['/hub.js', '/panel.js.map', '/..%2fpanel.js', '/toString']) assert.equal((await p.ask('GET', file)).status, 404, file);
});
