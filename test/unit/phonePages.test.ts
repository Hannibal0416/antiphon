import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import type { InboxView } from '@antiphon/shared/inbox/api';
import type { PhoneView } from '@antiphon/shared/phone/api';
import type { ToPhone } from '@antiphon/shared/phone/messages';
import { wholeCommand } from '@antiphon/shared/agents/common/asks';
import { qr } from '@antiphon/ui/hub/qr';
import { phoneName } from '../../apps/phone/src/phone';
import { openHub } from '../helpers/hub';

// What the Mac shows for adding a phone, and what the phone's page does when the connection breaks.

test('phone: the picture is the same as that of other programs', () => {
  // Compared with "qrcode" for Python, for every version that it can make.
  const hash = (text: string) =>
    createHash('sha256')
      .update(
        qr(text)
          .map((row) => row.map(Number).join(''))
          .join('\n'),
      )
      .digest('hex')
      .slice(0, 16);
  const long = `https://my-mac.tail1234.ts.net:47610/#ABCDEFGHJK${'x'.repeat(300)}`;
  assert.deepEqual(
    [14, 26, 42, 62, 84, 106, 122, 152, 180, 213].map((n) => hash(long.slice(0, n))),
    HASHES,
  );
  assert.throws(() => qr('x'.repeat(214)), /too long/);
});
const HASHES = [
  'b530501cd2b0419f',
  '4a5b0ce1af7df538',
  'e27a23891343cacc',
  '3f4bfe6b41f75ed8',
  '94d616afc2f45dd3',
  '45a460f3ac5d3d60',
  '8827ad15aea9d6a2',
  '2bb4c07290dec4c4',
  '4cf2cf4a3e8817d4',
  '8f14f9b13987906a',
];

test('phone: a yes from there needs a command that looks exactly as it runs', () => {
  assert.equal(wholeCommand('Bash', { command: 'git status\n\techo "é 中"' }), 'git status\n\techo "é 中"');
  assert.equal(wholeCommand('Bash', { CommandLine: 'ls' }), 'ls');
  for (const [tool, input] of [
    ['Edit', { command: 'ls' }],
    ['Bash', { command: 'ls', dangerouslyDisableSandbox: true }],
    ['Bash', { command: 'echo \u202efr- mr' }],
    ['Bash', { command: 'rm\u200b x' }],
    ['Bash', { command: 'ls\r rm x' }],
    ['Bash', { command: ['sh', '-c', 'ls'] }],
    ['Bash', { command: ' ' }],
    ['Bash', {}],
  ] as const)
    assert.equal(wholeCommand(tool, input), undefined, JSON.stringify(input));
});

const EMPTY: InboxView = { connectors: [], events: [], workflows: [], assistants: [], repo: '' };

async function page(t: TestContext, view: PhoneView, more: object = {}) {
  const now = { view };
  const p = await openHub('connectors', {
    'runs.places': () => ({ copy: true, last: 'copy' }),
    'inbox.list': () => EMPTY,
    'remote.read': () => ({ screenshots: false }),
    'phone.read': () => now.view,
    ...more,
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(20);
  const click = async (key: string) => {
    p.$(`[data-key="${key}"]`).click();
    await p.settle(20);
  };
  return {
    p,
    now,
    click,
    text: () => p.text('.page-connectors .detail'),
    did: () => p.calls.filter((c) => !c.name.endsWith('.read') && c.name !== 'inbox.list' && !c.name.startsWith('runs.')).map((c) => [c.name, c.args[0]]),
  };
}

const DEVICE = { id: 'd1', name: 'iPhone', added: Date.now(), seen: Date.now(), mayAllow: false };

test('phone: on the Mac, it is turned on, a phone is added with the picture, and may be allowed more or removed', async (t) => {
  const { p, now, click, text, did } = await page(
    t,
    { on: false, ready: false, devices: [] },
    {
      'phone.turn': ({ on }: { on: boolean }) => (now.view = { on, ready: on, url: 'https://my-mac.ts.net:47610/', devices: [] }),
      'phone.add': () => ({ code: 'ABCDE12345', url: 'https://my-mac.ts.net:47610/#ABCDE12345', until: Date.now() + 600_000 }),
      'phone.allow': () => {},
      'phone.remove': () => {},
      'phone.cancel': () => {},
      'hub.confirm': () => true,
    },
  );
  assert.match(text(), /Talk to your agent from a chat app/, 'without anything set up, the page begins with what there is');
  await click('open.phone');
  assert.match(text(), /Install Tailscale on this Mac and on your phone.*adds one entry to Tailscale/);
  await click('phone.on');
  await click('phone.add');
  assert.match(text(), /ABCDE 12345.*It counts once, for 10 more minutes/);
  assert.ok(p.$('.qr path').getAttribute('d')!.length > 1000);
  now.view = { ...now.view, devices: [DEVICE] };
  p.post({ type: 'changed', topic: 'phone' });
  await p.settle(20);
  assert.match(text(), /iPhone is added\..*May allow commands/);
  assert.equal(p.$('.qr'), null);
  p.$('[data-key="phone.allow.d1"]').click();
  await p.settle(20);
  await click('phone.remove.d1');
  assert.deepEqual(did(), [
    ['phone.turn', { on: true }],
    ['phone.add', undefined],
    ['phone.allow', { id: 'd1', on: true }],
    ['hub.confirm', { message: 'Remove iPhone?', detail: 'It can’t see or do anything here any more, from now on. If you lost it, remove it in Tailscale too.', action: 'Remove' }],
    ['phone.remove', { id: 'd1' }],
  ]);
});

test('phone: the Mac says what is wrong, and where to solve it', async (t) => {
  const { p, click, text, did } = await page(
    t,
    { on: true, ready: false, problem: 'Tailscale is off or not signed in.', solve: 'https://login.tailscale.com/x', devices: [DEVICE] },
    { 'hub.openUrl': () => {} },
  );
  assert.match(p.text('.page-connectors .list'), /Your iPhone and iPad.*Problem.*iPhone/);
  await click('open.phone');
  assert.match(text(), /Tailscale is off/);
  assert.equal(p.$('[data-key="phone.add"]'), null);
  await click('phone.solve');
  assert.deepEqual(did(), [['hub.openUrl', { url: 'https://login.tailscale.com/x' }]]);
});

test('phone: it knows what it is', () => {
  assert.equal(phoneName({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2)', maxTouchPoints: 5 } as Navigator), 'iPhone');
  assert.equal(phoneName({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 } as Navigator), 'iPad');
  assert.equal(phoneName({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 } as Navigator), 'Browser');
});

/** What the phone's page has of the browser. */
class Source {
  static all: Source[] = [];
  static CLOSED = 2;
  readyState = 1;
  private readonly on = new Map<string, (e: unknown) => void>();
  constructor(readonly url: string) {
    Source.all.push(this);
  }
  addEventListener(type: string, listener: (e: unknown) => void) {
    this.on.set(type, listener);
  }
  close() {
    this.readyState = 2;
  }
  fire(type: string, e: object = {}) {
    this.on.get(type)?.(e);
  }
  say(n: number, message: ToPhone) {
    this.fire('message', { lastEventId: String(n), data: JSON.stringify(message) });
  }
}

const HELLO: ToPhone = { type: 'hello', version: 1, mac: 'My Mac', device: 'iPhone', mayAllow: false };

async function client(t: TestContext) {
  const { Mac } = await import('../../apps/phone/src/mac');
  Source.all = [];
  const answers: { status: number; value?: unknown; error?: string }[] = [];
  const asked: { url: string; body?: any }[] = [];
  const was = new Map<string, PropertyDescriptor | undefined>();
  const put = (name: string, value: unknown) => {
    was.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  put('EventSource', Source);
  put('document', { hidden: false, addEventListener: () => {} });
  put('window', { addEventListener: () => {} });
  put('fetch', async (url: string, o?: { body?: string }) => {
    asked.push({ url, ...(o?.body && { body: JSON.parse(o.body) }) });
    const { status, ...body } = answers.shift() ?? { status: 200 };
    if (!status) throw new Error('no network');
    return { status, ok: status === 200, json: async () => body };
  });
  put('setInterval', () => 0);
  t.after(() => {
    for (const [name, before] of was)
      if (before) Object.defineProperty(globalThis, name, before);
      else delete (globalThis as Record<string, unknown>)[name];
  });
  const heard: ToPhone[] = [];
  const there: boolean[] = [];
  const mac = new Mac({ heard: (m) => void heard.push(m), connected: (is) => void there.push(is) });
  mac.start();
  return { mac, heard, there, asked, answers, sources: Source.all };
}

test('phone: its page sends a message again with the same key until it arrived', async (t) => {
  const c = await client(t);
  c.answers.push({ status: 0 }, { status: 502 }, { status: 200, value: 'there' });
  assert.equal(await c.mac.do({ type: 'resume', window: 'w', run: 'r' }), 'there');
  const keys = c.asked.map((a) => a.body.key);
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 1);
  c.answers.push({ status: 422, error: 'That only works on your Mac' });
  await assert.rejects(c.mac.do({ type: 'resume', window: 'w', run: 'r' }), /only works on your Mac/);
  assert.notEqual(c.asked.at(-1)!.body.key, keys[0]);
});

test('phone: its page goes on after the last thing it got, and opens its chats again on a new line', async (t) => {
  const c = await client(t);
  const chat = { window: 'w', chat: 'c' };
  c.sources[0].say(1, HELLO);
  await c.mac.do({ type: 'open', chat });
  c.sources[0].say(7, { type: 'may', mayAllow: true });
  c.sources[0].readyState = Source.CLOSED;
  c.sources[0].fire('error');
  for (const end = Date.now() + 3000; c.sources.length < 2 && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
  assert.match(c.sources[1].url, /&after=7$/);
  assert.equal(new URL(c.sources[0].url, 'http://x').searchParams.get('page'), new URL(c.sources[1].url, 'http://x').searchParams.get('page'));
  c.asked.length = 0;
  c.sources[1].say(1, HELLO);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(
    c.asked.map((a) => a.body.what),
    [{ type: 'open', chat }],
  );
});

test('phone: its page stops when the Mac took it off the list', async (t) => {
  const c = await client(t);
  c.sources[0].readyState = Source.CLOSED;
  c.answers.push({ status: 401 });
  c.sources[0].fire('error');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(c.heard, [{ type: 'removed' }]);
  assert.equal(c.sources.length, 1);
});
