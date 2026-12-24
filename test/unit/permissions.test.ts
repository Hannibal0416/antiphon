import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeConversation, tick } from '../helpers/conversation';

test('two requests at once are asked one after the other', async () => {
  const t = fakeConversation();
  const [a, b] = [t.permission('a'), t.permission('b')];
  assert.equal(t.notifications.length, 1);
  await t.conversation.sendText('yes');
  await tick();
  assert.deepEqual([a.answer, b.answer], ['yes', undefined]);
  await t.conversation.sendText('no');
  await tick();
  assert.equal(b.answer, 'no');
  assert.equal(t.asked(), undefined);
});

test('an old notification or button does not answer the next request', async () => {
  const t = fakeConversation();
  const [a, b] = [t.permission('a'), t.permission('b')];
  await t.conversation.sendText('no');
  t.notifications[0].answer('yes');
  t.conversation.answerPermission(t.views[0]!.id, 'yes');
  await tick();
  assert.deepEqual([a.answer, b.answer], ['no', undefined]);
});

test('a notification can answer', async () => {
  const t = fakeConversation();
  const a = t.permission('a');
  t.notifications[0].answer('yes');
  await tick();
  assert.equal(a.answer, 'yes');
});

test('words said before the question came up do not answer it', async () => {
  const t = fakeConversation();
  const [a, b] = [t.permission('a'), t.permission('b')];
  await t.speak('yes', true);
  await t.speak('yes');
  await tick();
  assert.deepEqual([a.answer, b.answer], ['yes', undefined]);

  const q = fakeConversation();
  const answers = q.questions(1);
  await q.speak('red');
  await tick();
  assert.ok(!answers.done);
});

test('"always" works only when offered, and unclear words are asked again', async () => {
  const t = fakeConversation();
  const a = t.permission('a');
  await t.conversation.sendText('always allow');
  await tick();
  assert.equal(a.answer, undefined);
  await t.conversation.sendText('yes');

  const b = t.permission('b', { always: 'X' });
  await t.conversation.sendText("don't ask again");
  await tick();
  assert.equal(b.answer, undefined);
  await t.conversation.sendText("yes, don't ask again");
  await tick();
  assert.equal(b.answer, 'always');
  assert.ok(t.info.some((i) => i.includes('From now on: X')));
});

test('several questions, by voice and by click', async () => {
  const t = fakeConversation();
  const answers = t.questions(2);
  const first = t.asked()!.id;
  await t.speak('two', true);
  await tick();
  assert.equal((t.asked() as { number: number }).number, 2);
  t.conversation.answerQuestion(first, 'Red'); // a late click on the first one
  assert.equal((t.asked() as { number: number }).number, 2);
  t.conversation.answerQuestion(t.asked()!.id, 'Red');
  await tick();
  assert.deepEqual(answers.answers, { Q0: 'Blue', Q1: 'Red' });
  assert.equal(t.asked(), undefined);
});

test('answering in your own words, and skipping', async () => {
  const t = fakeConversation();
  const a = t.questions(1);
  await t.conversation.sendText('something purple');
  await tick();
  assert.deepEqual(a.answers, { Q0: 'something purple' });
  const b = t.questions(2);
  await t.conversation.sendText('skip');
  await tick();
  assert.ok(b.done && b.answers === undefined);
});

test('a question waits behind a permission request', async () => {
  const t = fakeConversation();
  t.permission('a');
  const q = t.questions(1);
  assert.equal(t.asked()?.kind, 'permission');
  await t.conversation.sendText('yes');
  assert.equal(t.asked()?.kind, 'question');
  await t.conversation.sendText('red');
  await tick();
  assert.deepEqual(q.answers, { Q0: 'Red' });
});

test('the stop button and "goodbye" decline everything', async () => {
  const t = fakeConversation();
  const [a, q] = [t.permission('a'), t.questions(1)];
  await t.conversation.interrupt();
  await tick();
  assert.equal(a.answer, 'no');
  assert.ok(q.done && !q.answers);
  assert.equal(t.asked(), undefined);

  const again = t.questions(1);
  await t.speak('goodbye', true);
  await tick();
  assert.ok(again.done && !again.answers);
});

test('requests that are withdrawn, or whose session ended', async () => {
  const t = fakeConversation();
  const abort = new AbortController();
  const a = t.permission('a', { signal: abort.signal });
  const b = t.permission('b');
  const other = t.permission('d', { session: 2 });
  abort.abort();
  await tick();
  assert.equal(a.answer, 'no');
  assert.match((t.asked() as { title: string }).title, / b/);
  t.sessionClosed(1);
  await tick();
  assert.equal(b.answer, 'no');
  assert.equal(other.answer, undefined);
  assert.match((t.asked() as { title: string }).title, / d/);
});

for (const [name, result, say, want] of [
  ['accepted with your changes', { input: { a: 1 } }, 'yes', 'yes'],
  ['every change undone counts as no', { empty: true }, 'yes', 'no'],
  ['declined', {}, 'no', 'no'],
  ['stop button closes the diff', {}, undefined, 'no'],
] as const) {
  test(`reviewing an edit: ${name}`, async () => {
    const t = fakeConversation();
    const log: string[] = [];
    t.conversation.reviewer = {
      open: (id) => !!log.push(`open ${id}`),
      finish: (id) => (log.push(`finish ${id}`), result as { input?: Record<string, unknown>; empty?: boolean }),
    };
    const a = t.permission('a');
    const { diff, id } = t.asked() as { diff: boolean; id: number };
    assert.equal(diff, true);
    if (say) await t.conversation.sendText(say);
    else await t.conversation.interrupt();
    await tick();
    assert.equal(a.answer, want);
    if (want === 'yes') assert.deepEqual(a.input, { a: 1 });
    assert.deepEqual(log, [`open ${id}`, `finish ${id}`]);
  });
}
