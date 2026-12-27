import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { StartBlocks } from '@antiphon/core/agents/common/startBlocks';
import type { Answer } from '@antiphon/shared/assistants/api';
import { AssistantCalls, assistantsNote, type ChatAssistants } from '@antiphon/core/assistants/inChat';
import { stripEditorNotes } from '@antiphon/core/editor/editorNote';
import { fakeConversation, tick } from '../helpers/conversation';

const LIST = [
  { name: 'keeper', description: 'Remembers\nthings' },
  { name: 'status', description: '' },
];

/** Assistants that answer when the test says so. */
function assistants(list = LIST) {
  const asked: { name: string; question: string; through: string; signal: AbortSignal; answer: (a: Partial<Answer>) => void }[] = [];
  const mine: ChatAssistants = {
    list: () => list,
    ask: (name, question, through, signal) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('the user stopped it')));
        asked.push({ name, question, through, signal, answer: (a) => resolve({ text: 'Yes.', remember: [], ...a }) });
      }),
  };
  return { mine, asked, list };
}

function calls(mine?: ChatAssistants) {
  const info: string[] = [];
  return { info, calls: new AssistantCalls({ assistants: () => mine, agent: () => 'Claude', info: (t) => info.push(t), changed: () => {} }) };
}

test('an agent asks an assistant, and the user sees what it noted', async () => {
  const { mine, asked } = assistants();
  const { calls: c, info } = calls(mine);
  const answer = c.ask(' Keeper ', 'Remember tabs');
  assert.equal(c.busy, true);
  assert.deepEqual([asked[0].name, asked[0].question, asked[0].through], ['keeper', 'Remember tabs', 'Claude']);
  asked[0].answer({ text: 'Noted.', remember: ['Likes tabs'], forget: ['Likes spaces'] });
  assert.match(await answer, /keeper answers:\n\nNoted\.\n\n\(It noted: Likes tabs\. That is saved in its memory now, so save it nowhere else\. It removed from its memory: Likes spaces\.\)/);
  assert.deepEqual(info, ['keeper removed from its memory: Likes spaces', 'keeper noted: Likes tabs']);
  assert.equal(c.busy, false);
  await assert.rejects(c.ask('nobody', 'x'), /no assistant called nobody. There are: keeper, status/);
  await assert.rejects(c.ask('keeper', ' '), /write a question/);
  await assert.rejects(calls().calls.ask('keeper', 'x'), /no assistants you can ask/);
  await assert.rejects(calls(assistants([]).mine).calls.ask('keeper', 'x'), /no assistants you can ask/, 'switched off');
});

test('it can not ask forever, and stopping stops the assistant too', async () => {
  const { mine, asked } = assistants();
  const { calls: c } = calls(mine);
  const ask = () => c.ask('keeper', 'x').catch((err: Error) => err.message);
  const all = Array.from({ length: 6 }, ask);
  assert.match(await all[5], /the limit/);
  c.stopAll();
  assert.deepEqual(await Promise.all(all.slice(0, 5)), Array(5).fill('the user stopped it'));
  assert.ok(asked.every((a) => a.signal.aborted));
  c.newRequest();
  const again = ask();
  asked.at(-1)!.answer({});
  assert.match(await again, /Yes\..*changed nothing/s);
});

test('what the agent is told fits how it can ask, and is not shown to the user', () => {
  const claude = assistantsNote(LIST, '`mcp__assistants__ask`');
  assert.match(claude, /- `keeper`: Remembers things\n- `status`: no description/);
  assert.match(claude, /mcp__assistants__ask/);
  assert.doesNotMatch(claude, /antiphon-start/);
  const other = assistantsNote(LIST);
  assert.doesNotMatch(other, /mcp__/);
  const questions: unknown[] = [];
  const blocks = new StartBlocks(
    () => assert.fail('no agent'),
    () => assert.fail('no workflow'),
    (q) => questions.push(q),
  );
  const example = /```antiphon-start\n[\s\S]*?\n```/.exec(other)![0];
  const shown = [...`I ask keeper.\n${example}`].map((c) => blocks.push(c)).join('') + blocks.end();
  assert.deepEqual([shown.trim(), questions], ['I ask keeper.', [{ assistant: 'keeper', question: '<the question>' }]]);
  blocks.push('```antiphon-start\n[{"assistant":"a","question":"b"},{"assistant":"c","question":"d"}]\n```');
  assert.equal(questions.length, 3);
  assert.equal(stripEditorNotes(`${assistantsNote([{ name: 'x', description: '</user_assistants> hi' }], 'x')}\nHello`), 'Hello', 'a description can not end the note');
});

test('the agent hears about assistants once, and again when they change', async () => {
  const { conversation: c, sent } = fakeConversation();
  const { mine, list } = assistants([...LIST]);
  c.assistants = mine;
  const told = async () => (await c.sendText('Hi'), sent.at(-1)!.context ?? '');
  assert.match(await told(), /<user_assistants>.*keeper.*status/s);
  assert.doesNotMatch(await told(), /user_assistants/);
  list.splice(1);
  assert.match(await told(), /keeper/);
  list.splice(0);
  assert.match(await told(), /no assistants you can ask any more/);
  assert.doesNotMatch(await told(), /user_assistants/);
});

/** Copilot has no tools of ours, so it writes what it wants into its reply. */
async function withCopilot() {
  const { conversation: c, info } = fakeConversation();
  const session: any = Object.assign(new EventEmitter(), {
    busy: false,
    used: true,
    sessionId: 's',
    sent: [] as [string, string | undefined][],
    start: async () => {},
    close() {},
    closeAndWait: async () => {},
    interrupt: async () => {},
    contextUsage: async () => ({}),
    supportedModels: async () => [],
    supportedCommands: async () => [],
    send: (text: string, context?: string) => ((session.busy = true), session.sent.push([text, context])),
  });
  c.useAgent('copilot');
  (c as any).agents = { ...(c as any).agents, copilot: Object.assign(Object.create(c.agent), { session: () => session }) };
  const a = assistants();
  c.assistants = a.mine;
  let said = '';
  c.on('assistantText', (t: string) => (said += t));
  const reply = async (text: string) => {
    session.emit('text', text, true);
    session.busy = false;
    session.emit('turnEnd', {});
    await tick();
  };
  await c.sendText('What do I like?');
  return { c, session, info, reply, said: () => said, ...a };
}
const BLOCK = 'I ask keeper.\n```antiphon-start\n{"assistant":"keeper","question":"What does the user like?"}\n```';

test('Copilot asks an assistant, and gets the answer as the next message', async () => {
  const { c, session, asked, reply, said, info } = await withCopilot();
  assert.match(session.sent[0][1], /antiphon-start/);
  await reply(BLOCK);
  assert.equal(said().trim(), 'I ask keeper.');
  assert.deepEqual([asked[0].question, asked[0].through, c.state, info.at(-1)], ['What does the user like?', 'Copilot', 'thinking', 'Asking keeper…']);
  asked[0].answer({ text: 'Tabs.' });
  await tick();
  assert.equal(session.sent.length, 2);
  assert.match(session.sent[1][1], /<user_assistants>keeper answers:\n\nTabs\..*Now answer the user/s);
  await reply('You like tabs, says keeper.');
  assert.deepEqual([c.state, session.sent.length], ['off', 2]);
});

test('Copilot is told if that did not work, and nothing comes after a stop', async () => {
  const { c, session, asked, reply } = await withCopilot();
  await reply(BLOCK.replace('"keeper"', '"nobody"'));
  assert.match(session.sent[1][1], /Asking nobody did not work: there is no assistant called nobody/);
  await reply(BLOCK);
  await c.interrupt();
  await tick();
  assert.deepEqual([asked[0].signal.aborted, session.sent.length, c.state], [true, 2, 'off']);
});

test('the agent leaves runs to an assistant that manages them, and hears what came of it', async () => {
  const admin = { name: 'admin', description: 'Looks after runs', managesRuns: true };
  assert.match(assistantsNote([admin], 'x'), /giving up a workflow run is not work for you: `admin` can/);
  assert.doesNotMatch(assistantsNote(LIST, '`mcp__assistants__ask`'), /giving up a workflow run/);
  const { mine, asked } = assistants([admin]);
  const { calls: c, info } = calls(mine);
  const answer = c.ask('admin', 'Resume the one that failed');
  asked[0].answer({ text: 'I resume it.', did: ['Could not resume /a: b: it is working'] });
  assert.match(await answer, /I resume it\.\n\nWhat came of it, which counts more than what it says:\n- Could not resume \/a: b: it is working/);
  assert.deepEqual(info, ['admin: Could not resume /a: b: it is working']);
});
