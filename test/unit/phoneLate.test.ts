import assert from 'node:assert/strict';
import { test } from 'node:test';
import { otherWindow } from '../helpers/otherWindow';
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

test('phone: what a window is slow to take arrives once, although the door moves meanwhile', async (t) => {
  const p = await phone(t);
  const there = otherWindow(t, process.env.HOME!, p.project);
  await there.ready();
  there.say({ type: 'send', text: 'Hello there' });
  await until(p.chatNow, 'the chat in the list');
  const { window, chat } = p.chatNow()!;
  await p.mac.do({ type: 'open', chat: { window, chat } });
  there.freeze();
  const sent = p.mac.do({ type: 'do', chat: { window, chat }, command: { type: 'send', text: 'Only once' } });
  await new Promise((r) => setTimeout(r, 200));
  await p.hub.ask('phone.turn', { on: false });
  await p.turnOn();
  there.thaw();
  await sent;
  await until(() => there.of('user').some((e) => e.text === 'Only once'), 'it arrived');
  assert.equal(there.of('user').filter((e) => e.text === 'Only once').length, 1);
});
