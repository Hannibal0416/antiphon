import assert from 'node:assert/strict';
import * as net from 'node:net';
import { test } from 'node:test';
import { door } from '../helpers/phone';
import { until } from '../helpers/window';

test('phone: if another program has the port, Antiphon takes the entry in Tailscale away, or phones would show its page', async (t) => {
  const w = await door(t);
  const { port } = await w.turnOn();
  await w.window.leave();
  w.window.dispose();
  const thief = net.createServer();
  t.after(() => thief.close());
  await until(() => !w.tailscale.read().serve.TCP[port], 'no window has it');
  await new Promise<void>((r) => thief.listen(port, '127.0.0.1', r));
  const two = w.start('two', 'Other App');
  t.after(async () => {
    await two.leave();
    two.dispose();
  });
  const hub = w.hubView(two);
  let now = await hub.ask('phone.read');
  for (const end = Date.now() + 15_000; now.on && Date.now() < end; now = await hub.ask('phone.read')) await new Promise((r) => setTimeout(r, 200));
  assert.match(now.problem, /Another program on this Mac uses port/);
  assert.ok(!w.tailscale.read().serve.TCP[port]);
  // On again, it takes another one.
  const again = await hub.ask('phone.turn', { on: true });
  assert.deepEqual([again.on, again.problem], [true, undefined]);
  assert.ok(!w.tailscale.read().serve.TCP[port]);
});
