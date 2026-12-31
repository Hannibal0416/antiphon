import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import type { InboxView } from '@antiphon/shared/inbox/api';
import type { PhoneView } from '@antiphon/shared/phone/api';
import { permissionRequest as acpAsks } from '@antiphon/core/agents/acp/toolInfo';
import type { ToolInfo } from '@antiphon/core/agents/acp/protocol';
import { permissionRequest as claudeAsks } from '@antiphon/core/agents/common/toolText';
import { wholeCommand } from '@antiphon/core/agents/common/wholeCommand';
import { qr } from '@antiphon/ui/hub/qr';
import { phoneName } from '../../apps/phone/src/phone';
import { otherApp } from '../helpers/app';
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

test('phone: a yes from there needs a command that looks exactly as it runs, and nothing besides', () => {
  const at = (input: object) => wholeCommand(input as Record<string, unknown>, '/work/shop');
  assert.equal(at({ command: 'git status\n\techo "é 中"' }), 'git status\n\techo "é 中"');
  assert.equal(at({ CommandLine: 'ls', toolSummary: 'Lists', Cwd: '/work/shop/' }), 'ls');
  assert.equal(at({ command: 'ls', description: 'Lists', timeout: 5, run_in_background: true, dangerouslyDisableSandbox: false }), 'ls');
  for (const input of [
    { command: 'ls', dangerouslyDisableSandbox: true },
    { command: 'ls', sandbox_permissions: 'require_escalated' },
    { command: 'ls', additional_permissions: { network: true } },
    { command: 'ls', cwd: '/etc' },
    { command: 'ls', env: { PATH: '/tmp' } },
    { command: 'ls', CommandLine: 'rm -rf ~' },
    { command: 'echo \u202efr- mr' },
    { command: 'rm\u200b x' },
    { command: 'rm \u3164x' },
    { command: 'rm \u2800x' },
    { command: 'ls\u2028rm x' },
    { command: 'ls\r rm x' },
    { command: `echo hi${' '.repeat(50)}; rm x` },
    { command: `echo hi${'\n'.repeat(9)}rm x` },
    { command: ['sh', '-c', 'ls'] },
    { command: ' ' },
    {},
  ])
    assert.equal(at(input), undefined, JSON.stringify(input));
});

test('phone: the agents say which question is about a command only', () => {
  assert.equal(claudeAsks('Bash', { command: 'ls' }).isCommand, true);
  assert.equal(claudeAsks('Edit', { command: 'ls' }).isCommand, false);
  const asks = (more: object) => acpAsks({ toolCallId: 't', kind: 'execute', title: 'ls', rawInput: { command: 'ls' }, ...more } as ToolInfo, undefined).isCommand;
  assert.equal(asks({}), true);
  assert.equal(asks({ title: 'Allow access to /etc and all of the network' }), false);
  assert.equal(asks({ kind: 'other', title: 'Bash' }), false);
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

test('phone: over SSH, the page doesn’t offer what only the Mac can do', async (t) => {
  const OFF: PhoneView = { on: false, ready: false, hasCode: false, devices: [] };
  const says = async () => {
    const { p } = await page(t, OFF);
    return p.document.body.textContent as string;
  };
  assert.match(await says(), /with a page of its own or a chat app[\s\S]*Your iPhone and iPad/);
  otherApp(t, {}, { phone: false });
  assert.doesNotMatch(await says(), /iPhone|page of its own/);
});

const DEVICE = { id: 'd1', name: 'iPhone', added: Date.now(), seen: Date.now(), mayAllow: false };

test('phone: on the Mac, it is turned on, a phone is added with the picture, and may be allowed more or removed', async (t) => {
  let until = () => Date.now() + 600_000;
  const { p, now, click, text, did } = await page(
    t,
    { on: false, ready: false, hasCode: false, devices: [] },
    {
      'phone.turn': ({ on }: { on: boolean }) => (now.view = { on, ready: on, hasCode: false, url: 'https://my-mac.ts.net:47610/', devices: [] }),
      'phone.add': () => ((now.view = { ...now.view, hasCode: true }), { code: 'ABCDE12345', url: 'https://my-mac.ts.net:47610/#ABCDE12345', until: until() }),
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
  // Somebody tried wrong ones.
  now.view = { ...now.view, hasCode: false };
  p.post({ type: 'changed', topic: 'phone' });
  await p.settle(20);
  assert.match(text(), /doesn’t count any more/);
  assert.equal(p.$('.qr'), null);
  // It ends by itself.
  until = () => Date.now() + 100;
  await click('phone.add');
  assert.ok(p.$('.qr'));
  await p.settle(1700);
  assert.match(text(), /The code ended/);
  assert.equal(p.$('.qr'), null);
  until = () => Date.now() + 600_000;
  await click('phone.add');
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
    ['phone.add', undefined],
    ['phone.add', undefined],
    ['phone.allow', { id: 'd1', on: true }],
    ['hub.confirm', { message: 'Remove iPhone?', detail: 'It can’t see or do anything here any more, from now on. If you lost it, remove it in Tailscale too.', action: 'Remove' }],
    ['phone.remove', { id: 'd1' }],
  ]);
});

test('phone: the Mac says what is wrong, and where to solve it', async (t) => {
  const { p, click, text, did } = await page(
    t,
    { on: true, ready: false, hasCode: false, problem: 'Tailscale is off or not signed in.', solve: 'https://login.tailscale.com/x', devices: [DEVICE] },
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

test('phone: what could not be turned on is said, with the way to solve it', async (t) => {
  const failed: PhoneView = { on: false, ready: false, hasCode: false, problem: 'Tailscale has to be told once.', solve: 'https://login.tailscale.com/f/serve', devices: [] };
  const { p, click, text } = await page(
    t,
    { on: false, ready: false, hasCode: false, devices: [] },
    { 'phone.turn': () => failed, 'phone.read': () => (p_.isTried ? failed : { ...failed, problem: undefined, solve: undefined }) },
  );
  await click('open.phone');
  p_.isTried = true;
  await click('phone.on');
  assert.match(text(), /has to be told once.*Open the page.*Install Tailscale/);
  assert.ok(p.$('[data-key="phone.on"]'));
});
const p_ = { isTried: false };

test('connectors: without any, the page begins with the kinds there are, also after the last one is deleted', async (t) => {
  let view = EMPTY;
  const one = { id: 'g', kind: 'github', repo: 'acme/app', what: 'issues', label: '', every: 5, active: true, from: '' };
  const { p, text } = await page(t, { on: false, ready: false, hasCode: false, devices: [] }, { 'inbox.list': () => view });
  view = { ...EMPTY, connectors: [one as never] };
  p.post({ type: 'changed', topic: 'inbox' });
  await p.settle(20);
  await p.$('[data-key="open.g"]').click();
  view = EMPTY;
  p.post({ type: 'changed', topic: 'inbox' });
  await p.settle(20);
  assert.match(text(), /New connector/);
});
