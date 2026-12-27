import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slowTwo } from '../helpers/together';
import { steps, until } from '../helpers/window';

// The slower half of togetherOne.test.ts: a chat is closed while its agent still starts or stops.

test('one agent: a chat that is closed while its agent starts keeps the conversation until that is gone', async (t) => {
  const w = await slowTwo(t, { start: 0.7 });
  w.here.say({ type: 'newSession' });
  await until(() => !w.running().length, 'the first one is gone');
  await w.chat.conversation.attachSession('saved', w.project);
  w.here.say({ type: 'send', text: 'Go on' });
  await until(() => w.running().length, 'it starts');
  const [pid] = w.running();
  w.page.close();
  assert.ok(!(await w.openThere('saved')).follows);
  assert.ok(!w.running().includes(pid));
});

test('one agent: closed and opened again at once in the same window, it is still only there', async (t) => {
  const w = await slowTwo(t, { stop: 1 });
  const [pid] = w.running();
  w.here.say({ type: 'send', text: steps({ sleep: 1500 }) });
  await until(() => w.chat.conversation.busy, 'it works');
  w.app.answers.push(() => 'Open Again');
  w.page.close();
  await until(() => w.window.chats.all.at(-1)!.session === w.session, 'it is open again');
  assert.ok(!w.running().includes(pid), 'only after the first agent had stopped');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await w.openThere(w.session)).follows?.app, 'Test App');
  await assert.rejects(w.two.chats.side.conversation.attachSession(w.session, w.project), /it is open in Test App/);
});
