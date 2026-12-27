import assert from 'node:assert/strict';
import * as http from 'node:http';
import { test, type TestContext } from 'node:test';
import type { FromPhone, ToPhone } from '@antiphon/shared/phone/messages';
import { addMe, Mac } from '../../apps/phone/src/mac';
import { door, LOGIN, NAME } from '../helpers/phone';
import { textOf } from '../helpers/together';
import { steps, until } from '../helpers/window';

// The phone's own code with the real door. Only the browser and Tailscale are pretended.

async function phone(t: TestContext) {
  const w = await door(t);
  const { port } = await w.turnOn();
  const net = { isOff: false, /** This often, the answer to a message is lost on its way. */ loses: 0, posts: [] as string[], open: new Set<http.ClientRequest>() };
  const pretend: Record<string, unknown> = {
    document: { hidden: false, addEventListener: () => {} },
    window: { addEventListener: () => {}, setInterval: () => 0 },
    fetch: (path: string, o: RequestInit = {}) =>
      new Promise<Response>((resolve, reject) => {
        const lost = () => reject(new TypeError('Load failed'));
        if (net.isOff) return lost();
        if (path === '/api/do') net.posts.push(o.body as string);
        const headers = { Host: `${NAME}:${port}`, Origin: `https://${NAME}:${port}`, 'Tailscale-User-Login': LOGIN, 'Sec-Fetch-Site': 'same-origin', ...(o.headers as Record<string, string>) };
        const req = http.request({ host: '127.0.0.1', port, path, method: o.method ?? 'GET', headers, agent: false }, (res) => {
          if (path === '/api/do' && net.loses-- > 0) return (res.destroy(), lost());
          const body = new ReadableStream<Uint8Array>({
            start: (c) => {
              res.on('data', (d: Buffer) => c.enqueue(new Uint8Array(d)));
              res.on('end', () => c.close());
              res.on('error', (err) => c.error(err));
            },
          });
          resolve(new Response(body, { status: res.statusCode! }));
        });
        net.open.add(req);
        req.on('close', () => net.open.delete(req));
        o.signal?.addEventListener('abort', () => req.destroy());
        req.on('error', lost);
        req.end(o.body as string | undefined);
      }),
  };
  const was = Object.keys(pretend).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(pretend)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const me = await addMe((await w.add()).code, 'iPhone');
  const got: ToPhone[] = [];
  const there: boolean[] = [];
  const mac = new Mac(me, { heard: (m) => void got.push(m), connected: (is) => void there.push(is) });
  t.after(() => {
    net.isOff = true;
    for (const req of net.open) req.destroy();
    for (const [name, before] of was)
      if (before) Object.defineProperty(globalThis, name, before);
      else delete (globalThis as Record<string, unknown>)[name];
  });
  const events = () => got.flatMap((m) => (m.type === 'event' ? [m.event] : []));
  const chatNow = () => got.flatMap((m) => (m.type === 'list' ? [m.projects.flatMap((p) => p.chats)] : [])).at(-1)?.[0];
  /** A tunnel. */
  const cut = () => {
    net.isOff = true;
    for (const req of net.open) req.destroy();
  };
  return { ...w, net, mac, me, got, there, events, chatNow, cut };
}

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
  await until(() => textOf(p.events()).includes('I heard you'), 'the answer');
  assert.equal(textOf(p.events()), textOf(here.got));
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
