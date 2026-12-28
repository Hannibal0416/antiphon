import assert from 'node:assert/strict';
import { test } from 'node:test';
import { door } from '../helpers/phone';

// The port is in the address on the Home Screen of the phone, so it has to stay the same.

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

test('phone: a window that can’t let go of its port does so as soon as Tailscale is back, and the port stays the same', async (t) => {
  const w = await door(t);
  const { port } = await w.turnOn();
  const two = w.start('two', 'Other App');
  t.after(async () => {
    await two.leave();
    two.dispose();
  });
  const other = w.hubView(two);
  w.tailscale.change((s) => (s.asks = 'https://login.tailscale.com/x'));
  assert.match((await other.ask('phone.turn', { on: false })).problem, /still there/);
  await new Promise((r) => setTimeout(r, 2500));
  w.tailscale.change((s) => delete s.asks);
  const now = await other.ask('phone.turn', { on: true });
  assert.equal(now.problem, undefined);
  assert.equal((await w.turnOn()).port, port);
});
