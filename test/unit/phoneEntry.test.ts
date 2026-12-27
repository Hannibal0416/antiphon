import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { test } from 'node:test';
import { door, NAME } from '../helpers/phone';
import { until } from '../helpers/window';

// What Tailscale is told, when it is slow or can't be told at all.

test('phone: turned off while Tailscale is slow, it is closed at once, and the entry doesn’t come back', async (t) => {
  const w = await door(t);
  const p = await w.phone();
  // Somebody took the entry away, so the next look makes it again.
  w.tailscale.change((s) => ((s.serve = { TCP: {}, Web: {} }), (s.slow = 400)));
  await until(() => w.tailscale.read().ran.filter((r) => r.includes('--bg')).length > 1 || w.tailscale.read().serve.TCP[p.port], 'it looks again');
  w.tailscale.change((s) => (s.serve = { TCP: {}, Web: {} }));
  const off = w.hub.ask('phone.turn', { on: false });
  await until(async () => !(await w.view()).on, 'it says so');
  const asks = () =>
    p.ask('GET', '/api/me').then(
      (a) => a.status,
      () => 0,
    );
  assert.notEqual(await asks(), 200);
  assert.deepEqual([(await off).on, (await off).problem], [false, undefined]);
  await new Promise((r) => setTimeout(r, 2500));
  assert.ok(!w.tailscale.read().serve.TCP[p.port]);
  assert.equal(await asks(), 0, 'and the port is free');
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

test('phone: an entry that could not be taken away is not forgotten when it goes on with another port', async (t) => {
  const w = await door(t);
  const { port } = await w.turnOn();
  await w.hub.ask('phone.turn', { on: false });
  await until(() => !w.tailscale.read().serve.TCP[port], 'it is off');
  // As it is left behind if Tailscale could not be told, and then another program takes the port.
  const file = path.join(process.env.HOME!, '.antiphon/phone/door.json');
  fs.writeFileSync(file, JSON.stringify({ on: false, port, left: [port] }));
  w.tailscale.change((s) => {
    s.serve.TCP[port] = { HTTPS: true };
    s.serve.Web[`${NAME}:${port}`] = { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } };
  });
  fs.writeFileSync(path.join(path.dirname(file), 'said.json'), JSON.stringify({ window: 'gone', isBusy: true }));
  const thief = net.createServer().listen(port, '127.0.0.1');
  t.after(() => thief.close());
  const again = await w.turnOn();
  assert.notEqual(again.port, port);
  await until(() => !w.tailscale.read().serve.TCP[port], 'the old one is gone');
  assert.ok(w.tailscale.read().serve.TCP[again.port]);
});
