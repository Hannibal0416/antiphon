import assert from 'node:assert/strict';
import * as net from 'node:net';
import { test } from 'node:test';
import type { PhoneView } from '@antiphon/shared/phone/api';
import { door, NAME } from '../helpers/phone';
import { until } from '../helpers/window';

test('phone: while another program has the port, Tailscale doesn’t lead there, and the user hears why no phone gets in', async (t) => {
  const w = await door(t);
  const { port } = await w.turnOn();
  await w.window.leave();
  w.window.dispose();
  // Without a word, as after a crash: Tailscale still leads there.
  w.tailscale.change((s) => {
    s.serve.TCP[port] = { HTTPS: true };
    s.serve.Web[`${NAME}:${port}`] = { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } };
  });
  const thief = net.createServer();
  t.after(() => thief.close());
  await new Promise<void>((r) => thief.listen(port, '127.0.0.1', r));
  const two = w.start('two', 'Other App');
  t.after(async () => {
    await two.leave();
    two.dispose();
  });
  await until(() => !w.tailscale.read().serve.TCP[port], 'the entry is gone');
  const hub = w.hubView(two);
  const wait = async (is: (v: PhoneView) => unknown, what: string) => {
    for (const end = Date.now() + 9000; ; await new Promise((r) => setTimeout(r, 100))) {
      const now = await hub.ask('phone.read');
      if (is(now)) return now;
      assert.ok(Date.now() < end, what);
    }
  };
  const now = await wait((v) => v.problem, 'it says why');
  assert.match(now.problem!, /Something else on this Mac uses port/);
  assert.deepEqual([now.on, now.ready], [true, false]);
  assert.ok(!w.tailscale.read().serve.TCP[port]);
  // Once the port is free, it goes on there.
  thief.close();
  assert.match((await wait((v) => v.ready, 'it goes on')).url!, new RegExp(`:${port}/`));
});
