import assert from 'node:assert/strict';
import { test } from 'node:test';
import { antigravitySubagents } from '@antiphon/core/agents/antigravity/subagents';
import { ClaudeSession } from '@antiphon/core/agents/claude/claudeSession';
import type { TaskInfo } from '@antiphon/shared/types';
import { start } from '../helpers/acp';
import { fakeConversation } from '../helpers/conversation';
import { openPanel } from '../helpers/panel';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits for what comes when the agent gets to it, since a busy computer takes longer. The check after it says what is wrong. */
const until = async (done: () => boolean) => {
  for (const end = Date.now() + 10_000; !done() && Date.now() < end;) await pause(10);
};

test('after a summary Claude gets its instructions again, but not its subagents', async () => {
  const s = new ClaudeSession({
    cwd: '/p',
    permissionMode: 'ask',
    claudePath: '',
    askPermission: async () => ({ answer: 'no' }),
    askQuestions: async () => undefined,
    afterCompact: () => 'The brief',
  }) as any;
  const after = (agent_id?: string) => s.summarized({ hook_event_name: 'SessionStart', source: 'compact', agent_id });
  assert.deepEqual(await after(), { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'The brief' } });
  assert.deepEqual(await after('a'), {});
});

test("Claude's subagent gets a message after its step, or before it ends, and only its own", async () => {
  const s = new ClaudeSession({ cwd: '/p', permissionMode: 'ask', claudePath: '', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined }) as any;
  let tasks: TaskInfo[] = [];
  s.on('tasks', (l: TaskInfo[]) => (tasks = l));
  const system = (subtype: string, id: string, more: object = {}) => s.taskList.handle({ type: 'system', subtype, task_id: id, task_type: 'local_agent', description: id, ...more });
  const step = (agent_id?: string, hook_event_name = 'PostToolUse') => s.betweenSteps({ hook_event_name, agent_id });
  system('task_started', 'a');
  system('task_started', 'b');
  s.tellTask('a', 'Use tabs');
  assert.deepEqual(
    tasks.map((t) => t.notes?.[0].state),
    ['waiting', undefined],
  );
  assert.deepEqual([await step('b'), await step()], [{}, {}]);
  const got = await step('a', 'PostToolUseFailure');
  assert.match(got.hookSpecificOutput.additionalContext, /The user wrote[\s\S]*Use tabs$/);
  assert.equal(got.hookSpecificOutput.hookEventName, 'PostToolUseFailure');
  assert.deepEqual(await step('a'), {}, 'once');
  s.tellTask('a', 'And be brief');
  const end = () => s.beforeEnd({ hook_event_name: 'SubagentStop', agent_id: 'a', last_assistant_message: 'I used tabs' });
  const kept = await end();
  assert.deepEqual([kept.decision, /And be brief/.test(kept.reason)], ['block', true]);
  assert.deepEqual(await end(), {}, 'then it may end');
  system('task_notification', 'a', {
    status: 'completed',
    summary: 'This agent\'s report was delivered to you as a message from "a" (its SubagentHandback call). Read it there; it is not repeated here.',
  });
  s.tellTask('b', 'Too late');
  system('task_notification', 'b', { status: 'stopped', summary: '' });
  await pause(350);
  assert.deepEqual(
    tasks.map((t) => t.notes?.map((n) => n.state)),
    [['delivered', 'delivered'], ['missed']],
  );
  assert.equal(tasks[0].report, 'I used tabs', 'its own words, not the notice');
  assert.throws(() => s.tellTask('b', 'x'), /already finished/);

  // As a helper, it is the main agent of its session.
  assert.throws(() => s.steer('x', () => {}), /already finished/);
  s.turnActive = true;
  let delivered = 0;
  s.steer('Look at b.ts', () => delivered++);
  assert.deepEqual([await step('a'), delivered], [{}, 0]);
  assert.match((await s.beforeEnd({ hook_event_name: 'Stop' })).reason, /b\.ts/);
  assert.equal(delivered, 1);
});

const begin = (id: string, prompt: string) => ({ update: { sessionUpdate: 'tool_call', toolCallId: id, title: `job ${id}`, status: 'pending', rawInput: { agent_type: 'general-purpose', prompt } } });
const done = (id: string, text: string, rawInput?: object) => ({
  update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', ...(rawInput && { rawInput }), content: [{ type: 'content', content: { type: 'text', text } }] },
});

const read = (id: string, turns: string, text: string) => ({
  update: {
    sessionUpdate: 'tool_call',
    toolCallId: id,
    title: 'read',
    status: 'completed',
    rawInput: { agent_id: 'ag-1' },
    content: [{ type: 'content', content: { type: 'text', text: `Agent is idle. agent_id: ag-1, status: idle, total_turns: ${turns}\n${text}` } }],
  },
});

test("Copilot's main agent passes a message on to a subagent in the background, in the same turn", async (t) => {
  const a = await start(t);
  let tasks: TaskInfo[] = [];
  a.session.on('tasks', (l) => (tasks = l));
  const turn = a.say([
    begin('one', 'x'),
    done('one', 'Agent started in background with agent_id: ag-1.'),
    begin('two', 'y'),
    { sleep: 700 },
    { update: { sessionUpdate: 'tool_call', toolCallId: 'w', title: 'write', status: 'pending', rawInput: { agent_id: 'ag-1', message: 'm' } } },
    done('w', 'Message delivered to agent ag-1.'),
    { sleep: 700 },
    read('r1', '1', '\n[Turn 0]\nFirst'),
    read('r2', '1', '\nNo turns starting at turn 1.'),
    read('r3', '2', '\n[Turn 0]\nFirst\n\n[Turn 1]\n[Message]\nBe brief\n\n[Response]\nSecond'),
    { sleep: 50 },
  ]);
  await until(() => tasks.length === 2 && tasks[0].writes === 'lead');
  assert.deepEqual(
    tasks.map((x) => x.writes),
    ['lead', undefined],
    'one that it waits for would be cancelled',
  );
  assert.throws(() => a.session.tellTask('two', 'x'), /nobody can write/);
  a.session.tellTask('one', 'Use tabs');
  assert.equal(tasks[0].notes?.[0].state, 'passing');
  await until(() => a.text.includes('Use tabs'));
  assert.match(a.text, /`write_agent` with agent_id ag-1 [\s\S]*Use tabs/);
  assert.deepEqual([a.ends, a.session.busy], [0, true], 'the turn goes on');
  await until(() => tasks[0].notes?.[0].state !== 'passing');
  assert.deepEqual([tasks[0].notes?.[0].state, a.ends], ['delivered', 0], 'before the turn ends');
  await turn;
  assert.equal(a.ends, 1);
  assert.deepEqual([tasks[0].status, tasks[0].report], ['completed', 'Second']);
  assert.throws(() => a.session.tellTask('one', 'x'), /already finished/);
});

test("Antigravity doesn't say which subagent was written to", () => {
  const { relay } = antigravitySubagents;
  assert.deepEqual([relay!.sent({ toolCallId: '1', title: 'Run send_message' }), relay!.sent({ toolCallId: '1', title: 'Run invoke_subagent' })], [{}, undefined]);
  assert.match(relay!.steps({ title: 'Reviewer', prompt: 'Look at it' })[0], /"Reviewer", whose task begins with "Look at it"/);
});

test('the conversation writes to the right one, and shows it', () => {
  const { conversation, info } = fakeConversation();
  const inside = conversation as any;
  const told: string[] = [];
  inside.session.tellTask = (id: string, text: string) => told.push(`${id}: ${text}`);
  inside.showTasks(inside.session, [{ id: 'a', kind: 'agent', title: 'Review', status: 'running', startedAt: 1, steps: [] }]);
  conversation.tellTask('a', '  Use tabs ');
  conversation.tellTask('a', '  ');
  assert.deepEqual([told, info], [['a: Use tabs'], ['You to “Review”: Use tabs']]);
  assert.throws(() => conversation.tellTask('gone', 'x'), /no longer there/);
});

test('the box in the agent map stays in place while the map is drawn again', (t) => {
  const p = openPanel();
  t.after(() => p.close());
  const task = (more: Partial<TaskInfo> = {}): TaskInfo => ({ id: 'a', kind: 'agent', title: 'Review', status: 'running', startedAt: 1, steps: [], writes: 'direct', ...more });
  const show = (...tasks: TaskInfo[]) => p.post({ type: 'tasks', tasks });
  show(task(), task({ id: 'b', title: 'Other', writes: undefined }));
  p.click('#agents');
  p.click('[data-key="b"]');
  assert.equal(p.$('.tell'), null, 'nobody can write to this one');
  p.click('#mapBack');
  p.click('[data-key="a"]');
  const box = p.$('.tell textarea');
  box.focus();
  box.value = 'Use ta';
  let removed = 0;
  new p.window.MutationObserver((l: any[]) => (removed += l.filter((m) => [...m.removedNodes].includes(p.$('.tell'))).length)).observe(p.$('#mapBody'), { childList: true });
  show(task({ steps: ['Read a.ts'], now: 'Read a.ts', notes: [{ text: 'Hello', state: 'delivered' }] }));
  assert.ok(p.$('.tell textarea') === box && p.document.activeElement === box && box.value === 'Use ta');
  assert.match(p.text('#mapBody'), /It reads this after its current step[\s\S]*HelloDelivered[\s\S]*Read a\.ts/);
  const press = (more: object) => box.dispatchEvent(new p.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...more }));
  p.sent.length = 0;
  press({ isComposing: true });
  press({ shiftKey: true });
  assert.deepEqual(p.sent, []);
  press({});
  assert.deepEqual([p.sent, box.value], [[{ type: 'tellTask', id: 'a', text: 'Use ta' }], '']);
  box.value = 'Half a sen';
  show(task({ status: 'completed', endedAt: 2 }));
  assert.match(p.text('.tell'), /It has ended/);
  assert.equal(p.$('.tell button').disabled, true);
  p.click('#mapBack');
  p.click('[data-key="a"]');
  assert.equal(removed, 0);
  assert.deepEqual(p.errors, []);
});
