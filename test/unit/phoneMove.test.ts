import assert from 'node:assert/strict';
import * as net from 'node:net';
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

test('phone: a window that closes takes its entry in Tailscale away before it lets go of the port, and the next one makes its own', async (t) => {
  const w = await door(t);
  const p = await w.phone();
  const two = w.start('two', 'Other App');
  const three = w.start('three', 'Third App');
  // Whoever gets the port while Tailscale leads there could show the phone a page of its own.
  let isLate = false;
  const watching = setInterval(() => {
    const thief = net.createServer().on('error', () => {});
    thief.listen(p.port, '127.0.0.1', () => {
      if (w.tailscale.read().serve.TCP?.[p.port]) isLate = true;
      thief.close();
    });
  }, 7);
  t.after(() => clearInterval(watching));
  await w.window.leave();
  w.window.dispose();
  assert.ok(!w.tailscale.read().serve.TCP[p.port], 'the entry is gone');
  await until(() => w.tailscale.read().serve.TCP[p.port], 'the next one has it');
  clearInterval(watching);
  assert.equal(isLate, false);
  p.got.length = 0;
  for (const end = Date.now() + 5000; ; await new Promise((r) => setTimeout(r, 50))) {
    const isThere = await p.connect().then(
      () => true,
      () => false,
    );
    if (isThere) break;
    assert.ok(Date.now() < end, 'nobody took over');
  }
  await until(() => p.of('hello').length, 'the beginning');
  // Both at the same moment, as when VS Code quits.
  await Promise.all([two.leave(), three.leave()]);
  two.dispose();
  three.dispose();
  assert.ok(!w.tailscale.read().serve.TCP[p.port], 'nothing is left');
});
