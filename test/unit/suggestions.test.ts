import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test, type TestContext } from 'node:test';
import { SUGGEST_REPLY, ourTools, toolsNote } from '@antiphon/core/agents/common/ourTools';
import { StartBlocks, withoutStartBlocks } from '@antiphon/core/agents/common/startBlocks';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import type { VoiceState } from '@antiphon/shared/types';
import { fakeConversation, tick } from '../helpers/conversation';
import { openPanel } from '../helpers/panel';

const block = (text: string) => `\`\`\`antiphon-start\n${JSON.stringify({ suggest: text })}\n\`\`\``;

/** A chat with an agent that only does what the test says. */
async function chat(id: 'claude' | 'copilot', suggests = true) {
  const { conversation: c, permission } = fakeConversation();
  const session: any = Object.assign(new EventEmitter(), {
    busy: false,
    used: true,
    sessionId: 's',
    sent: [] as [string, string | undefined][],
    start: async () => {},
    close() {},
    closeAndWait: async () => {},
    interrupt: async () => end(),
    contextUsage: async () => ({}),
    supportedModels: async () => [],
    supportedCommands: async () => [],
    send: (text: string, context?: string) => ((session.busy = true), session.sent.push([text, context])),
  });
  const end = (info: object = {}) => {
    session.busy = false;
    session.emit('turnEnd', info);
  };
  let options: any;
  c.suggests = suggests;
  if (id === 'copilot') c.useAgent(id);
  else (c as any).session = undefined;
  (c as any).agents = { ...(c as any).agents, [id]: Object.assign(Object.create(c.agent), { session: (o: object) => ((options = o), session) }) };
  let said = '';
  const got: (string | undefined)[] = [];
  c.on('assistantText', (t: string) => (said += t));
  c.on('suggestion', (t?: string) => got.push(t));
  await c.sendText('Look for the bug');
  const reply = (text: string, info?: object) => {
    session.emit('text', text, true);
    end(info);
  };
  return { c, session, reply, got, permission, said: () => said, options: () => options };
}

test('an agent without suggestions of its own writes one into its reply, which the user does not see there', async () => {
  const { c, session, reply, got, said } = await chat('copilot');
  assert.ok(session.sent[0][1].includes(SUGGEST_REPLY));
  reply(`Shall I fix it?\n\n${block('Yes, fix\nit')}`);
  assert.equal(said().trim(), 'Shall I fix it?');
  assert.deepEqual(got, ['Yes, fix it']);
  assert.equal(session.sent.length, 1, 'nothing goes back to the agent');
  await c.sendText('No');
  assert.deepEqual(got, ['Yes, fix it', undefined], 'gone once the user wrote');
  reply('Fine.');
  await tick();
  assert.equal(got.length, 2);
});

test('there is no suggestion after an error or a stop, or if it is too long', async () => {
  const failed = await chat('copilot');
  failed.reply(block('Yes'), { error: 'broken' });
  assert.deepEqual(failed.got, []);
  const long = await chat('copilot');
  long.reply(block('x'.repeat(301)));
  assert.deepEqual(long.got, []);
  const stopped = await chat('copilot');
  stopped.session.emit('text', `${block('Yes')}\n`, true);
  await stopped.c.interrupt();
  await stopped.c.sendText('Go on');
  stopped.reply('Done.');
  assert.deepEqual(stopped.got, [], 'nor with the reply after it');
});

test('one of Claude Code comes after its turn, and only counts while the user has the word', async () => {
  const { c, session, reply, got, permission, options } = await chat('claude');
  assert.equal(options().suggests, true);
  reply('Shall I fix it?');
  session.emit('suggestion', 'yes, fix it');
  assert.deepEqual(got, ['yes, fix it']);
  permission('/tmp/a');
  assert.deepEqual(got, ['yes, fix it', undefined], 'a permission is answered first');
  (c as any).asks.declineAll();
  await c.sendText('No');
  session.emit('suggestion', 'too late');
  assert.equal(got.length, 2);
  reply('Fine.');
  session.emit('suggestion', 'again');
  c.newSession();
  assert.deepEqual(got.slice(2), ['again', undefined], 'gone with its conversation');
});

test('in the background, where nobody reads along, no agent is asked for suggestions', async () => {
  const { session, options } = await chat('copilot', false);
  assert.doesNotMatch(session.sent[0][1], /"suggest"/);
  assert.equal(options().suggests, false);
  assert.equal(toolsNote(ourTools({ board: {} as never }, 'copilot'), '', 'x', []).includes('"suggest"'), false);
});

test('a saved conversation shows no suggestion, and a block of another kind is still read', () => {
  assert.equal(withoutStartBlocks(`Shall I?\n${block('Yes')}`).trim(), 'Shall I?');
  const got: unknown[] = [];
  const blocks = new StartBlocks(
    (task) => got.push(task),
    undefined,
    undefined,
    undefined,
    (reply) => got.push(reply),
  );
  for (const c of `${block('Yes')}\n\`\`\`antiphon-start\n{"with":"codex","agent":"a","description":"d","prompt":"p"}\n\`\`\``) blocks.push(c);
  assert.deepEqual([got[0], (got[1] as any).with], ['Yes', 'codex']);
});

// ---- the page

const state = (s: VoiceState): PanelEvent => ({ type: 'state', state: s, active: false, muted: false, replyMode: 'text' });

function page(t: TestContext) {
  const p = openPanel();
  t.after(() => {
    p.close();
    assert.deepEqual(p.errors, []);
  });
  p.sent.length = 0;
  /** Whether the page took the key, so that it doesn't go to the next button. */
  const press = (key: string, more: object = {}) => !p.$('#input').dispatchEvent(new p.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
  return { ...p, press, input: p.$('#input'), take: p.$('#take') };
}

test('the suggestion is in the empty box: Tab takes it, and Enter sends it', (t) => {
  const p = page(t);
  const usual = p.input.placeholder;
  assert.ok(!p.press('Tab') && p.take.hidden, 'without one, Tab goes on to the next button');
  p.post(state('off'), { type: 'suggestion', text: 'Yes, fix it' });
  assert.deepEqual([p.input.placeholder, p.input.value, p.take.hidden], ['Yes, fix it', '', false]);
  p.press('Enter');
  assert.deepEqual(p.sent, [], 'nothing is sent that was not taken');
  assert.ok(!p.press('Tab', { shiftKey: true }), 'the way back is free');
  assert.ok(p.press('Tab'));
  assert.deepEqual([p.input.value, p.take.hidden], ['Yes, fix it', true]);
  assert.ok(!p.press('Tab'), 'and then the way on too');
  p.press('Enter');
  assert.deepEqual(p.sent, [{ type: 'send', text: 'Yes, fix it' }]);
  assert.deepEqual([p.input.value, p.input.placeholder, p.take.hidden], ['', usual, true]);
});

test('the suggestion makes room for what the user types, and for an agent at work', (t) => {
  const p = page(t);
  const usual = p.input.placeholder;
  p.type('No');
  p.post({ type: 'suggestion', text: 'Yes' });
  assert.ok(!p.press('Tab') && p.take.hidden);
  assert.equal(p.input.value, 'No');
  p.type('');
  p.post(state('thinking'));
  assert.deepEqual([p.input.placeholder, p.take.hidden], [usual, true]);
  p.post(state('off'));
  assert.deepEqual([p.input.placeholder, p.take.hidden], ['Yes', false]);
  p.click('#take');
  assert.equal(p.input.value, 'Yes');
  p.type('');
  p.post({ type: 'suggestion' });
  assert.deepEqual([p.input.placeholder, p.take.hidden], [usual, true]);
});
