import assert from 'node:assert/strict';
import { test } from 'node:test';
import { door } from '../helpers/phone';
import { until } from '../helpers/window';

// The door for phones among the windows of a Mac: one has it, and it is there for as long as one is open.

test('phone: turned off in one window and on again at once, it keeps its port, which is in the address on the Home Screen', async (t) => {
  const w = await door(t);
  const { port } = await w.turnOn();
  const two = w.start('two', 'Other App');
  t.after(async () => {
    await two.leave();
    two.dispose();
  });
  const other = w.hubView(two);
  await other.ask('phone.turn', { on: false });
  const now = await other.ask('phone.turn', { on: true });
  assert.equal(now.on, true);
  assert.equal((await w.turnOn()).port, port);
});

test('phone: another window takes over the door, and the last one takes the entry in Tailscale away', async (t) => {
  const w = await door(t);
  const p = await w.phone();
  const two = w.start('two', 'Other App');
  await w.window.leave();
  w.window.dispose();
  assert.ok(w.tailscale.read().serve.TCP[p.port], 'there is still a window');
  const there = () =>
    p.ask('GET', '/').then(
      (a) => a.status === 200,
      () => false,
    );
  for (const end = Date.now() + 12_000; !(await there()); await new Promise((r) => setTimeout(r, 100))) assert.ok(Date.now() < end, 'nobody took over');
  p.got.length = 0;
  await p.connect();
  await until(() => p.of('hello').length, 'the beginning');
  await two.leave();
  two.dispose();
  await until(() => !w.tailscale.read().serve.TCP[p.port], 'the entry is gone');
  // The next window makes it again, because the user turned it on.
  const three = w.start('three', 'Third App');
  await until(() => w.tailscale.read().serve.TCP[p.port], 'the entry is back');
  await three.leave();
  three.dispose();
});

test('phone: if Tailscale can’t be told that it is off, the user hears so, and it is tried again', async (t) => {
  const w = await door(t);
  const { port } = await w.turnOn();
  w.tailscale.change((s) => (s.asks = 'https://login.tailscale.com/x'));
  assert.match((await w.hub.ask('phone.turn', { on: false })).problem, /its entry for Antiphon is still there/);
  w.tailscale.change((s) => delete s.asks);
  const now = await w.hub.ask('phone.turn', { on: false });
  assert.deepEqual([now.on, now.problem], [false, undefined]);
  assert.ok(!w.tailscale.read().serve.TCP[port]);
});
