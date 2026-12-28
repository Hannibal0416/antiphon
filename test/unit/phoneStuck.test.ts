import assert from 'node:assert/strict';
import { test } from 'node:test';
import { door } from '../helpers/phone';
import { otherWindow } from '../helpers/otherWindow';
import { until } from '../helpers/window';

// The slow cases of the door for phones, each of which waits for something that doesn't come.

test('phone: a window that stands still gets a message once, however often the phone sends it', async (t) => {
  const w = await door(t);
  const there = otherWindow(t, process.env.HOME!, w.project);
  await there.ready();
  there.say({ type: 'send', text: 'Hello there' });
  const p = await w.phone();
  const ref = await p.chat('Hello there');
  await p.do({ type: 'open', chat: ref });
  there.freeze();
  const what = { type: 'do', chat: ref, command: { type: 'send', text: 'Only once' } } as const;
  // Nobody knows whether it arrived.
  assert.equal((await p.do(what, 'the-same-key')).status, 504);
  there.thaw();
  assert.equal((await p.do(what, 'the-same-key')).status, 200);
  await until(() => there.of('user').some((e) => e.text === 'Only once'), 'it arrived');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(there.of('user').filter((e) => e.text === 'Only once').length, 1);
});
