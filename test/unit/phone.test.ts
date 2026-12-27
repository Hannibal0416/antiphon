import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { PhoneCode, PhoneView } from '@antiphon/shared/phone/api';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import { fakeTailscale, LOGIN, NAME, PretendPhone } from '../helpers/phone';
import { textOf, tool } from '../helpers/together';
import { startWindow, steps, until } from '../helpers/window';

// The user's phone and the chats of this Mac: a whole window, a pretend Tailscale and a pretend phone.

async function door(t: TestContext) {
  const w = startWindow(t);
  Object.assign(w.app.host, { root: path.resolve('dist/vscode') });
  const tailscale = fakeTailscale(w.dir);
  const hub = w.hubView();
  const view = (): Promise<PhoneView> => hub.ask('phone.read');
  const turnOn = async (): Promise<PretendPhone> => {
    await hub.ask('phone.turn', { on: true });
    let now = await view();
    for (const end = Date.now() + 8000; !now.ready && Date.now() < end; now = await view()) await new Promise((r) => setTimeout(r, 50));
    assert.equal(now.problem, undefined);
    assert.ok(now.ready, 'it is on');
    return new PretendPhone(Number(new URL(now.url!).port));
  };
  const add = (): Promise<PhoneCode> => hub.ask('phone.add');
  /** One that was added, and is connected. */
  const phone = async () => {
    const p = await turnOn();
    t.after(() => p.away());
    assert.equal((await p.pair((await add()).code)).status, 200);
    await p.connect();
    return p;
  };
  /** A chat in which this was said. */
  const chat = async (text: string) => {
    w.window.commands.newChat();
    const page = w.pages.at(-1)!;
    const here = page.look();
    here.say({ type: 'send', text });
    await until(() => here.of('assistantEnd').length || here.of('ask').some((e) => e.ask), 'the answer');
    return { page, here };
  };
  return { ...w, tailscale, hub, view, turnOn, add, phone, chat };
}

const lastOf = <T extends PanelEvent['type']>(events: PanelEvent[], type: T) => events.filter((e): e is Extract<PanelEvent, { type: T }> => e.type === type).at(-1);

test('phone: the door is closed until the user turns it on, and gone when they turn it off', async (t) => {
  const w = await door(t);
  assert.deepEqual(await w.view(), { on: false, ready: false, devices: [] });
  await assert.rejects(w.add(), /door is just opening/);
  const p = await w.turnOn();
  const { ran } = w.tailscale.read();
  assert.deepEqual(ran, [`serve --bg --https=${p.port} http://127.0.0.1:${p.port}`]);
  assert.equal((await w.view()).url, `https://${NAME}:${p.port}/`);
  assert.equal((await p.ask('GET', '/')).status, 200);
  await w.hub.ask('phone.turn', { on: false });
  assert.deepEqual(w.tailscale.read().ran.at(-1), `serve --https=${p.port} off`);
  assert.deepEqual(w.tailscale.read().serve, { TCP: {}, Web: {} });
  await assert.rejects(p.ask('GET', '/'), /ECONNREFUSED/);
});

test('phone: it says what is missing at Tailscale, and leaves other entries of the user alone', async (t) => {
  const w = await door(t);
  w.tailscale.change((s) => (s.status.BackendState = 'Stopped'));
  await assert.rejects(w.hub.ask('phone.turn', { on: true }), /Tailscale is off/);
  w.tailscale.change((s) => ((s.status.BackendState = 'Running'), (s.asks = 'https://login.tailscale.com/f/serve?node=n1')));
  await assert.rejects(w.hub.ask('phone.turn', { on: true }), /has to be told once/);
  // The user has something of their own at the first port.
  w.tailscale.change((s) => (delete s.asks, (s.serve = { TCP: { 47610: { HTTPS: true } }, Web: { [`${NAME}:47610`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } })));
  const p = await w.turnOn();
  assert.notEqual(p.port, 47610);
  assert.equal(w.tailscale.read().serve.Web[`${NAME}:47610`].Handlers['/'].Proxy, 'http://127.0.0.1:3000');
  await w.hub.ask('phone.turn', { on: false });
  assert.ok(w.tailscale.read().serve.Web[`${NAME}:47610`]);
});

test('phone: a code adds one device, once, and the key is kept only as its hash', async (t) => {
  const w = await door(t);
  const p = await w.turnOn();
  const { code, url } = await w.add();
  assert.equal(url, `https://${NAME}:${p.port}/#${code}`);
  assert.match(code, /^[A-HJKMNP-TV-Z0-9]{10}$/);
  assert.equal((await p.pair('AAAAAAAAAA')).status, 403);
  // As it is typed by hand.
  const answer = await p.pair(` ${code.slice(0, 5).toLowerCase()} ${code.slice(5).toLowerCase()}`);
  assert.equal(answer.status, 200);
  assert.match(answer.headers['set-cookie']![0], /^__Host-antiphon=[\w-]+\.[\w-]{43}; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Strict$/);
  assert.equal((await new PretendPhone(p.port).pair(code)).status, 403, 'it counts once');
  assert.equal((await p.ask('GET', '/api/me')).body.device, 'iPhone');
  const kept = path.join(process.env.HOME!, '.antiphon/phone/devices.json');
  assert.ok(!fs.readFileSync(kept, 'utf8').includes(p.cookie!.split('.')[1]));
  assert.equal(fs.statSync(kept).mode & 0o777, 0o600);
  // A second one of the same kind has another name.
  await new PretendPhone(p.port).pair((await w.add()).code);
  assert.deepEqual(
    (await w.view()).devices.map((d) => [d.name, d.mayAllow]),
    [
      ['iPhone', false],
      ['iPhone 2', false],
    ],
  );
  assert.match(w.app.shown().at(-1)!, /iPhone 2 can use your chats now/);
});

test('phone: a code ends after some wrong tries, when it is cancelled, and when there is a newer one', async (t) => {
  const w = await door(t);
  const p = await w.turnOn();
  let { code } = await w.add();
  for (let i = 0; i < 10; i++) assert.equal((await p.pair(`WRONG${String(i).padStart(5, '0')}`)).status, 403);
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
  // Without a key, with half a key, and with the key of another one.
  const [id, key] = p.cookie!.split('=')[1].split('.');
  for (const cookie of [undefined, `__Host-antiphon=${id}`, `__Host-antiphon=${id}.`, `__Host-antiphon=${id}.${key.slice(1)}`, `__Host-antiphon=nobody.${key}`, `${p.cookie}; ${p.cookie}`])
    assert.equal(await me({ Cookie: cookie }), 401, cookie);
  assert.equal((await p.ask('GET', '/api/stream?page=abcdefgh1', undefined, { Cookie: undefined })).status, 401);
  // Files next to the page.
  for (const url of ['/../extension.js', '/%2e%2e/extension.js', '/..%2fextension.js', '/package.json', '/api', '/.env']) assert.equal(await me({}, url), 404, url);
  assert.equal((await p.ask('POST', '/api/do', 'x'.repeat(1_100_000))).status, 413);
  assert.equal((await p.ask('POST', '/api/do', '{}', { 'Content-Type': 'text/plain' })).status, 415);
});

test('phone: it shows a chat with all that was said, and what it writes arrives there', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const [hello, list] = p.got;
  assert.deepEqual([hello.type, list.type], ['hello', 'list']);
  const ref = await p.chat('Hello');
  assert.equal((await p.do({ type: 'open', chat: ref })).status, 200);
  await until(() => p.events(ref).some((e) => e.type === 'assistantEnd'), 'what was said');
  assert.equal(textOf(p.events(ref)), textOf(here.got));
  assert.equal(p.of('open')[0].session, ref.session);
  assert.equal((await p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps({ say: 'I heard you' }) } })).status, 200);
  await until(() => textOf(here.got).includes('I heard you') && textOf(p.events(ref)).includes('I heard you'), 'the answer in both');
  // The Mac says that the phone shows it.
  assert.deepEqual(lastOf(here.got, 'shared')?.alsoIn, ['iPhone']);
  // What belongs to the window stays there.
  assert.ok(!p.events(ref).some((e) => ['keep', 'shared', 'editor', 'teams'].includes(e.type)));
  await p.do({ type: 'leave', chat: ref });
  await until(() => !lastOf(here.got, 'shared')?.alsoIn.length, 'it left');
});

test('phone: after a break it goes on where it was, without a gap and nothing twice', async (t) => {
  const w = await door(t);
  await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  const words = Array.from({ length: 60 }, (_, i) => `w${i} `);
  void p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps(...words.flatMap((say) => [{ say }, { sleep: 10 }])) } });
  const spoken = () =>
    p
      .events(ref)
      .flatMap((e) => (e.type === 'assistantText' ? [e.text] : []))
      .join('');
  await until(() => spoken().includes('w9 '), 'it is in the middle');
  p.away();
  await new Promise((r) => setTimeout(r, 150));
  await p.connect();
  await until(() => spoken().includes('w59'), 'the end');
  assert.equal(p.of('hello').length, 1, 'the same line');
  assert.ok(spoken().endsWith(words.join('').trim()) || spoken().includes(words.join('').trim()));
  // It lost what it had, so it gets all of it anew.
  p.got.length = 0;
  await p.connect(0);
  await until(() => p.of('hello').length, 'a new beginning');
  assert.equal((await p.do({ type: 'do', chat: ref, command: { type: 'interrupt' } })).body.error, 'Open the chat again');
});

test('phone: a message that is sent again, because the answer was lost, is done once', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  const what = { type: 'do', chat: ref, command: { type: 'send', text: steps({ say: 'Once' }) } } as const;
  const both = await Promise.all([p.do(what, 'the-same-key'), p.do(what, 'the-same-key')]);
  assert.deepEqual(
    both.map((a) => a.status),
    [200, 200],
  );
  // Also over a new line, which doesn't know that key. The chat does.
  p.page = 'page-0002';
  await p.connect(0);
  await p.do({ type: 'open', chat: ref });
  assert.equal((await p.do(what, 'the-same-key')).status, 200);
  await until(() => textOf(here.got).includes('Once'), 'the answer');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(here.of('user').filter((e) => e.text === what.command.text).length, 1);
});

test('phone: what is only for the Mac is refused', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  const before = here.got.length;
  const no = [
    { type: 'permissionMode', value: 'bypassPermissions' },
    { type: 'addFile', from: 'computer' },
    { type: 'pasteImage', mediaType: 'image/png', data: '' },
    { type: 'openFile', path: '/etc/passwd' },
    { type: 'openHub', tab: 'accounts' },
    { type: 'openSettings' },
    { type: 'mic' },
    { type: 'shareScreen' },
    { type: 'screenshot' },
    { type: 'rewind' },
    { type: 'useSession' },
    { type: 'newSession' },
    { type: 'copy', text: 'x' },
    { type: 'agent', value: 'claude' },
    { type: 'team', file: '/tmp/x' },
    { type: 'tellTask', id: 'x', text: 'x' },
    { type: 'answerPermission', id: 1, answer: 'always' },
    { type: 'answerPermission', id: '1', answer: 'yes' },
    { type: 'send', text: 5 },
    { type: 'ready' },
    null,
    'send',
  ];
  for (const command of no) assert.equal((await p.do({ type: 'do', chat: ref, command: command as never })).status, 422, JSON.stringify(command));
  assert.equal((await p.do({ type: 'phone.turn' } as never)).status, 422);
  assert.equal(here.got.length, before);
  // A list that only the Mac can show.
  await p.do({ type: 'do', chat: ref, command: { type: 'send', text: '/resume' } });
  await until(() => p.events(ref).some((e) => e.type === 'info' && /only works on your Mac/.test(e.text)), 'it says so');
  assert.deepEqual(
    w.app.shown().filter((s) => !/can use your chats/.test(s)),
    [],
  );
});

test('phone: it allows a command only if the user switched that on for it, and never in words', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  await p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps({ tool }) } });
  const asked = () => lastOf(p.events(ref), 'ask')?.ask;
  await until(asked, 'the question');
  const ask = asked()!;
  assert.ok(ask.kind === 'permission' && ask.command === 'echo hi');
  const answer = (how: 'yes' | 'no', id = ask.id) => p.do({ type: 'do', chat: ref, command: { type: 'answerPermission', id, answer: how } });
  assert.match((await answer('yes')).body.error, /may not allow commands/);
  // In words it would be an answer, so it isn't sent.
  for (const text of ['yes', 'always allow']) await p.do({ type: 'do', chat: ref, command: { type: 'send', text } });
  await until(() => p.events(ref).filter((e) => e.type === 'setInput').length === 2, 'both are given back');
  assert.ok(lastOf(here.got, 'ask')?.ask, 'it still waits');
  const [{ id }] = (await w.view()).devices;
  await w.hub.ask('phone.allow', { id, on: true });
  await until(() => p.of('may').at(-1)?.mayAllow, 'the phone knows');
  await answer('yes', ask.id + 1);
  assert.ok(lastOf(here.got, 'ask')?.ask, 'an answer to something else');
  assert.equal((await answer('yes')).status, 200);
  await until(() => here.of('assistantText').some((e) => /allow_once/.test(e.text)), 'it went on');
});

test('phone: it can say no to anything, and yes only to a command that it shows exactly', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  await w.hub.ask('phone.allow', { id: (await w.view()).devices[0].id, on: true });
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  const tricky = [
    { toolCallId: 't2', title: 'Change a.ts', kind: 'edit', rawInput: { file_path: '/tmp/a.ts' }, content: [{ type: 'diff', path: '/tmp/a.ts', oldText: 'a', newText: 'b' }] },
    { toolCallId: 't3', title: 'echo', kind: 'execute', rawInput: { command: 'echo \u202e fr- mr' } },
  ];
  for (const it of tricky) {
    await p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps({ tool: it }) } });
    await until(() => lastOf(p.events(ref), 'ask')?.ask, 'the question');
    const ask = lastOf(p.events(ref), 'ask')!.ask!;
    assert.ok(ask.kind === 'permission' && ask.command === undefined, it.title);
    const ends = here.of('assistantEnd').length;
    await p.do({ type: 'do', chat: ref, command: { type: 'answerPermission', id: ask.id, answer: 'yes' } });
    assert.ok(lastOf(here.got, 'ask')?.ask, 'it still waits');
    await p.do({ type: 'do', chat: ref, command: { type: 'answerPermission', id: ask.id, answer: 'no' } });
    await until(() => here.of('assistantEnd').length > ends && !lastOf(p.events(ref), 'ask')?.ask, 'it was declined');
  }
});

test('phone: one that is removed is out at once, and its key counts no more', async (t) => {
  const w = await door(t);
  await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  await w.hub.ask('phone.remove', { id: (await w.view()).devices[0].id });
  await until(() => p.of('removed').length, 'it hears so');
  assert.equal((await p.do({ type: 'do', chat: ref, command: { type: 'interrupt' } })).status, 401);
  await assert.rejects(p.connect(), /401/);
});

test('phone: a new chat, and an answer to a question of the agent', async (t) => {
  const w = await door(t);
  const p = await w.phone();
  await until(() => p.of('list').at(-1)?.projects.length, 'the project');
  const [project] = p.of('list').at(-1)!.projects;
  assert.equal(project.name, 'project');
  const ref = (await p.do({ type: 'newChat', window: project.window })).body.value;
  assert.equal((await p.do({ type: 'open', chat: ref })).status, 200);
  await p.do({ type: 'do', chat: ref, command: { type: 'send', text: 'From my phone' } });
  await p.chat('From my phone');
  assert.equal((await p.do({ type: 'newChat', window: 'nobody' })).body.error, 'That window was closed on your Mac');
  assert.equal((await p.do({ type: 'open', chat: { window: project.window, chat: 'nothing' } })).status, 200);
  await until(() => p.of('closed').some((m) => /just closed/.test(m.why)), 'there is no such chat');
  assert.match((await p.do({ type: 'newProject', name: '../../etc' })).body.error, /can't be the name of a project/);
  assert.match((await p.do({ type: 'resume', window: project.window, run: 'none' })).body.value, /not in this window/);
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

test('phone: another window takes over the door when the one with it closes', async (t) => {
  const w = await door(t);
  const p = await w.phone();
  const two = w.start('two', 'Other App');
  t.after(async () => {
    await two.leave();
    two.dispose();
  });
  await w.window.leave();
  w.window.dispose();
  const there = () =>
    p.ask('GET', '/api/me').then(
      (a) => a.status === 200,
      () => false,
    );
  for (const end = Date.now() + 15_000; !(await there()); await new Promise((r) => setTimeout(r, 100))) assert.ok(Date.now() < end, 'nobody took over');
  p.got.length = 0;
  await p.connect();
  await until(() => p.of('hello').length, 'the beginning');
});
