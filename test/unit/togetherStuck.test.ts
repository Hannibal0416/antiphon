import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { infosOf, last, said, slowTwo, twoPrograms } from '../helpers/together';
import { steps, until } from '../helpers/window';

// The rest of togetherWait.test.ts, which takes a while: no wait lasts for ever.

test('waiting: an agent that hangs when it starts is stopped, and the other window goes on', async (t) => {
  const w = await slowTwo(t, {});
  await w.two.follow(w.others[0]);
  const there = w.pages.at(-1)!.look();
  await until(() => last(there, 'shared')?.runsIn, 'it is shown there');
  const [pid] = w.running();
  fs.writeFileSync(path.join(w.dir, 'hangs'), '');
  w.chat.conversation.setupChanged();
  w.here.say({ type: 'send', text: 'Go on' });
  await until(() => w.running().length && !w.running().includes(pid), 'it starts again');
  await new Promise((r) => setTimeout(r, 200));
  w.page.close();
  fs.rmSync(path.join(w.dir, 'hangs'));
  const end = Date.now() + 9000;
  while (!infosOf(there.got).includes('It goes on here') && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  assert.match(infosOf(there.got), /It goes on here/);
  there.say({ type: 'send', text: steps({ say: 'Well again' }) });
  await until(() => said(there, 'Well again'), 'the answer');
  assert.equal(w.two.chats.all.at(-1)!.session, w.session);
});

test('waiting: a window that stands still is given up after a moment', async (t) => {
  const { there, open } = await twoPrograms(t);
  const third = open('Third App');
  await until(() => third.others.some((o) => o.app === 'VS Code'), 'the third one lists it');
  there.freeze();
  await assert.rejects(third.window.follow(third.others.find((o) => o.app === 'VS Code')!), /VS Code doesn't answer/);
});
