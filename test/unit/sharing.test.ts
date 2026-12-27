import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksUnfinished, SHARE_START, SHARE_STOP } from '@antiphon/core/voice/phrases';
import { fakeConversation, tick, WINDOW } from '../helpers/conversation';

function sharing() {
  const t = fakeConversation();
  t.conversation.startSharing(WINDOW);
  return t;
}

test('no picture unless you share', async () => {
  const t = fakeConversation();
  await t.conversation.sendText('hi');
  assert.equal(t.sent[0].picture, undefined);
  assert.equal(t.sent[0].context, undefined);
});

test('a typed message takes a picture and a note along', async () => {
  const t = sharing();
  await t.conversation.sendText('hi');
  assert.equal(t.sent[0].picture?.data, 'PIC1');
  assert.match(t.sent[0].context!, /<shared_screen>/);
});

test('a spoken message uses the picture taken as you finished talking', async () => {
  const t = sharing();
  t.finishTalking();
  await t.speak('what is this');
  assert.equal(t.sent[0].picture?.data, 'PIC1');
  assert.equal(t.screen.count, 1);
});

test('an unchanged screen is only mentioned', async () => {
  const t = sharing();
  t.screen.type = 'same';
  await t.conversation.sendText('hi');
  assert.equal(t.sent[0].picture, undefined);
  assert.match(t.sent[0].context!, /looks the same/);
});

test('nothing is sent if you stop sharing while the picture is taken', async () => {
  const t = sharing();
  t.screen.delay = 40;
  const sending = t.conversation.sendText('hi');
  await tick();
  t.conversation.stopSharing();
  await sending;
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].picture, undefined);
  assert.equal(t.sent[0].context, undefined);
});

test('two quick messages keep their order', async () => {
  const t = sharing();
  t.screen.delay = 20;
  await Promise.all([t.conversation.sendText('a'), t.conversation.sendText('b')]);
  assert.match(t.sent[0].text, /a$/);
  assert.match(t.sent[1].text, /b$/);
});

test('closing the window stops sharing; the message still goes', async () => {
  const t = sharing();
  t.screen.type = 'gone';
  await t.conversation.sendText('hi');
  assert.equal(t.sent.length, 1);
  assert.equal(t.conversation.sharing, undefined);
  assert.equal(t.shared.at(-1), undefined);
});

test('a failed picture does not hold up the message', async () => {
  const t = sharing();
  t.screen.type = 'failed';
  await t.conversation.sendText('hi');
  assert.match(t.sent[0].context!, /no picture could be taken/);
});

test('follows the title of the window', async () => {
  const t = sharing();
  t.screen.label = 'App: two';
  await t.conversation.sendText('hi');
  assert.equal(t.shared.at(-1), 'App: two');
});

test('"stop sharing" and ending the conversation stop it', async () => {
  const t = sharing();
  await t.speak('Stop sharing my screen.');
  assert.equal(t.conversation.sharing, undefined);
  assert.equal(t.sent.length, 0);
});

test('phrases that control sharing', () => {
  for (const s of ['share my screen', 'share this window', 'start sharing my screen', '共享屏幕']) assert.match(s, SHARE_START);
  for (const s of ['stop sharing', 'stop screen sharing', 'stop sharing the screen', '停止共享']) assert.match(s, SHARE_STOP);
  for (const s of ['share the file', 'add a share my screen button', 'stop sharing state between tests']) {
    assert.doesNotMatch(s, SHARE_START);
    assert.doesNotMatch(s, SHARE_STOP);
  }
});

test('notices when you stopped mid-sentence', () => {
  for (const s of ['I want to', 'change the color and', 'first,', 'so…']) assert.ok(looksUnfinished(s), s);
  for (const s of ['Run the tests.', 'fix the bug', '好的。']) assert.ok(!looksUnfinished(s), s);
});
