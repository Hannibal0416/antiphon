import assert from 'node:assert/strict';
import { test } from 'node:test';
import { phone } from '../helpers/phonePage';
import { until } from '../helpers/window';

test('phone: what is written while the door moves arrives once, also on a slow line', async (t) => {
  const p = await phone(t);
  const { here } = await p.chat('Hello');
  await until(p.chatNow, 'the chat in the list');
  const { window, chat } = p.chatNow()!;
  await p.mac.do({ type: 'open', chat: { window, chat } });
  p.net.late = 40;
  for (let round = 1; round < 4; round++) {
    const text = `In round ${round}`;
    // Its answer is lost, and then the door is a new one.
    p.net.loses = round % 2;
    const sent = p.mac.do({ type: 'do', chat: { window, chat }, command: { type: 'send', text } });
    if (round % 2) await until(() => here.of('user').some((e) => e.text === text), 'it arrived');
    await p.hub.ask('phone.turn', { on: false });
    await p.turnOn();
    await sent;
    await until(() => here.of('user').some((e) => e.text === text), 'it arrived at last');
    assert.equal(here.of('user').filter((e) => e.text === text).length, 1);
  }
});
