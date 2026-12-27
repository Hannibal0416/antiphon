import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { Conversation } from '@antiphon/core/conversation';
import { fakeConversation, tick } from '../helpers/conversation';

test('requests of two chats never have the same number', async () => {
  const one = fakeConversation();
  const two = fakeConversation();
  const first = one.permission('/tmp/a.ts');
  const second = two.permission('/tmp/b.ts');
  await tick();
  const [a, b] = [one.asked()!.id, two.asked()!.id];
  assert.notEqual(a, b);
  // The buttons above a diff don't say which chat it is from.
  for (const { conversation } of [one, two]) conversation.answerPermission(b, 'yes');
  await tick();
  assert.deepEqual([first.answer, second.answer], [undefined, 'yes']);
});

test('an agent that is still starting ends with its chat', async () => {
  let ready = () => {};
  let started = 0;
  let closed = 0;
  const session = () =>
    Object.assign(new EventEmitter(), {
      start: () => (started++, new Promise<void>((r) => (ready = r))),
      close: () => closed++,
      closeAndWait: async () => void closed++,
    });
  const c = new Conversation('/tmp', async () => undefined, { ...agents, claude: Object.assign(Object.create(agents.claude), { session }) });
  const sending = c.sendText('hello');
  await tick();
  c.dispose();
  ready();
  await sending;
  assert.deepEqual([started, closed], [1, 1]);
});
