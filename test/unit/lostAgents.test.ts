import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { kindIn } from '@antiphon/core/agents/acp/failures';
import { Limits } from '@antiphon/core/agents/claude/failures';
import { ourTools, TextCalls } from '@antiphon/core/agents/common/ourTools';
import { ClaudeSession } from '@antiphon/core/agents/claude/claudeSession';
import { Subagents } from '@antiphon/core/agents/acp/subagents';
import { codexSubagents } from '@antiphon/core/agents/codex/subagents';
import { copilotSubagents } from '@antiphon/core/agents/copilot/subagents';
import { grokNews } from '@antiphon/core/agents/grok/extensions';
import { Helpers } from '@antiphon/core/agents/common/helpers';
import { WorkTracker, type TrackedTeam } from '@antiphon/core/board/workTracker';
import type { Failure, ListedRun, Run, RunAgent } from '@antiphon/shared/runs/api';
import { RunNotices } from '@antiphon/core/runs/runNotices';
import { handoverNote } from '@antiphon/core/runs/handover';
import { doneText, failureOfLost, hasNoResult, lostAgents, lostText, newsOf, notMadeUpFor } from '@antiphon/shared/runs/lost';
import { statusOf } from '@antiphon/shared/runs/status';
import { RunStore } from '@antiphon/core/runs/store';
import type { TaskInfo } from '@antiphon/shared/types';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import { resumeNote } from '@antiphon/core/workflows/teamChoice';
import { openHub } from '../helpers/hub';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LIMIT: Failure = { kind: 'limit' };

// ---- what each agent says

/** What Claude Code 2.1.358 sent when the API answered a subagent with an error, cut to what counts. */
const ERROR = (type: string, status: number) =>
  `Agent terminated early due to an API error: API Error: Request rejected (${status}) · Slow down. (error type ${type}, HTTP ${status}, model sent to the API: claude-sonnet-4-5)`;
const started = (id: string, toolId: string, more: object = {}) => ({
  type: 'system',
  subtype: 'task_started',
  task_id: id,
  tool_use_id: toolId,
  description: `Step 1: ${id}`,
  subagent_type: 'general-purpose',
  task_type: 'local_agent',
  prompt: 'x',
  ...more,
});
const failed = (id: string, error: string) => [
  { type: 'system', subtype: 'task_updated', task_id: id, patch: { status: 'failed', end_time: 1, error } },
  { type: 'system', subtype: 'task_notification', task_id: id, status: 'failed', output_file: '', summary: error },
];
/** Only one in the background sends its error as a message too. */
const errorMessage = (toolId: string, error?: string) => ({
  type: 'assistant',
  parent_tool_use_id: toolId,
  error,
  message: { model: '<synthetic>', usage: {}, content: [{ type: 'text', text: 'API Error' }] },
});

function claude() {
  const s = new ClaudeSession({ cwd: '/p', permissionMode: 'ask', claudePath: '', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined }) as any;
  const seen = { tasks: [] as TaskInfo[], waits: [] as number[] };
  s.on('tasks', (x: TaskInfo[]) => (seen.tasks = x));
  s.on('limitWait', (at: number) => seen.waits.push(at));
  return { seen, say: (...messages: object[]) => messages.forEach((m) => s.handle(m)) };
}

test('agents lost: Claude’s subagent at a 429 says so, whether the lead waits for it or not', async () => {
  const { seen, say } = claude();
  say(started('fg', 't1'), started('bg', 't2'), ...failed('fg', ERROR('rate_limit', 429)), errorMessage('t2', 'rate_limit'), ...failed('bg', 'It broke'));
  await pause(320);
  assert.deepEqual(
    seen.tasks.map((t) => [t.id, t.status, t.failure]),
    [
      ['fg', 'failed', LIMIT],
      ['bg', 'failed', LIMIT],
    ],
  );
  assert.ok(!('apiError' in seen.tasks[1]));
});

test('agents lost: the reset time counts for the subagents too, also when another request went through meanwhile', async () => {
  const { seen, say } = claude();
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const limit = (status: string) => ({ type: 'rate_limit_event', rate_limit_info: { status, ...(status === 'rejected' && { resetsAt }) } });
  say(started('a', 't1'), limit('rejected'), limit('allowed'), ...failed('a', ERROR('rate_limit', 429)));
  await pause(320);
  assert.deepEqual(seen.tasks[0].failure, { kind: 'limit', resetsAt: resetsAt * 1000 });
});

test('agents lost: other errors of the account and the service are told apart, and the rest is not one of them', async () => {
  const { seen, say } = claude();
  const all: [string, Failure | undefined][] = [
    [ERROR('authentication_failed', 401), { kind: 'signIn' }],
    [ERROR('billing_error', 400), { kind: 'billing' }],
    [ERROR('server_error', 529), { kind: 'server' }],
    [ERROR('invalid_request', 400), undefined],
    ['It found 429 files and gave up', undefined],
  ];
  all.forEach(([error], i) => say(started(`a${i}`, `t${i}`), ...failed(`a${i}`, error)));
  // One that had an error and went on, and one that failed and was then given more to do.
  say(started('ok', 'ok'), errorMessage('ok', 'overloaded'), { type: 'system', subtype: 'task_notification', task_id: 'ok', status: 'completed', output_file: '', summary: 'Fine' });
  say(started('re', 're'), ...failed('re', ERROR('rate_limit', 429)), started('re', 're'));
  await pause(320);
  assert.deepEqual(
    seen.tasks.map((t) => t.failure),
    [...all.map(([, f]) => f), undefined, undefined],
  );
});

test('agents lost: a short wait of a subagent before it tries again is no news, a long one is', () => {
  const { seen, say } = claude();
  const retry = (retry_delay_ms: number, error_category = 'rate_limit') => ({
    type: 'tool_progress',
    parent_tool_use_id: 't1',
    subagent_retry: { agent_id: 'a', attempt: 1, max_retries: 10, retry_delay_ms, error_status: 429, error_category },
  });
  say(retry(565), retry(36_592), retry(3600_000, 'server_error'));
  assert.deepEqual(seen.waits, []);
  say(retry(3600_000));
  assert.ok(Math.abs(seen.waits[0] - Date.now() - 3600_000) < 1000);
});

test('agents lost: a subagent of Copilot, Codex or Grok says what is known about its end', async () => {
  const last = (use: (s: Subagents) => void, rules = codexSubagents) => {
    let tasks: TaskInfo[] = [];
    const s = new Subagents(rules, (t) => (tasks = t));
    use(s);
    s.allEnded('stopped');
    return tasks[0];
  };
  const child = (s: Subagents, state: object) => {
    s.child({ sessionId: 'c', title: 'Step 1 dev', state: { state: 'running' } }, undefined);
    s.child({ sessionId: 'c', state: { state: 'idle', ...state } }, undefined);
  };
  // The protocol has no place for the reason. That it failed is told all the same.
  assert.deepEqual(last((s) => child(s, { stopReason: 'error' })).failure, { kind: 'other' });
  assert.deepEqual(last((s) => child(s, { stopReason: 'error', problem: 'API error (status 429): slow down' })).failure, LIMIT);
  assert.equal(last((s) => child(s, { stopReason: 'end_turn' })).failure, undefined);
  assert.equal(last((s) => child(s, { stopReason: 'max_tokens' })).failure, undefined);

  const update = { sessionUpdate: 'subagent_finished', child_session_id: 'c', status: 'failed', error: { code: 1, message: 'Internal error', data: { message: 'API error (status 429): slow down' } } };
  const { update: u } = grokNews('_x.ai/session_notification', { update }) as any;
  assert.deepEqual(u.state, { state: 'idle', stopReason: 'failed', problem: 'API error (status 429): slow down' });

  const call = { toolCallId: 'x', rawInput: { agent_type: 'explore', prompt: 'Look' } };
  const text = (t: string) => [{ type: 'content', content: { type: 'text', text: t } }];
  const copilot = (status: 'completed' | 'failed', t: string) => last((s) => (s.called(call as any, undefined), s.finished({ ...call, status, content: text(t) } as any)), copilotSubagents);
  assert.deepEqual(copilot('failed', 'You have hit your rate limit').failure, LIMIT);
  assert.equal(copilot('failed', 'It broke').failure, undefined);
  assert.equal(copilot('completed', 'The server answers 429 when it is busy').failure, undefined, 'what one found out is no failure');
});

test('agents lost: an agent that runs with another program keeps the kind of its failure', async () => {
  const sessions: any[] = [];
  const session = () => {
    const s = Object.assign(new EventEmitter(), { start: async () => {}, send: () => {}, close: () => {}, supportedModels: async () => [] });
    sessions.push(s);
    return s;
  };
  const helpers = new Helpers({
    agents: { codex: { id: 'codex', name: 'Codex', session } } as any,
    config: () => ({}) as any,
    cwd: () => '/p',
    mode: () => 'ask',
    role: () => undefined,
    roles: () => [],
    compactAt: () => undefined,
    askPermission: async () => ({ answer: 'no' }),
    askQuestions: async () => undefined,
    closed: () => {},
    edited: () => {},
    used: () => {},
    changed: () => {},
  });
  for (const description of ['a', 'b']) await helpers.start({ with: 'codex', agent: 'dev', description, prompt: 'x' });
  sessions[0].emit('turnEnd', { error: '429 Too Many Requests', failure: LIMIT });
  sessions[1].emit('turnEnd', { error: 'max turns', failure: { kind: 'other' } });
  assert.deepEqual(
    helpers.tasks.map((t) => t.failure),
    [LIMIT, undefined],
  );
});

// ---- what the run makes of it

const TEAM: TrackedTeam = {
  name: '/build',
  steps: [
    { title: 'Search', agents: ['Explore'] },
    { title: 'Write', agents: ['dev'] },
  ],
  offBoard: true,
};

/** A lead whose agents do what the test says, as fast as a refusal comes: one report has them all, and they have ended already. */
function lead() {
  const saved: Run[] = [];
  const info: string[] = [];
  const tracker = new WorkTracker({ board: () => undefined, folder: () => '/p', info: (x) => info.push(x), pause: 5, save: (r) => saved.push(r) });
  const list: TaskInfo[] = [];
  /** Agents that are shown together started at the same time, or a later one would do the work of the one before it. */
  let at: number | undefined;
  const add = (status: TaskInfo['status'], agentType: string, more: Partial<TaskInfo> = {}) => {
    const now = (at ??= Date.now());
    const t: TaskInfo = { id: `t${list.length}`, kind: 'agent', title: `Part ${list.length}`, agentType, status, startedAt: now, ...(status !== 'running' && { endedAt: now }), steps: [], ...more };
    list.push(t);
    return t;
  };
  const show = () => {
    at = undefined;
    tracker.tasks(list.map((t) => ({ ...t })));
  };
  return { tracker, add, show, saved, info, run: () => tracker.run! };
}

test('agents lost: when a limit stops all agents of a step, the run has failed, though the lead’s turn went through', async () => {
  const { tracker, add, show, run, info } = lead();
  tracker.requested('Go', TEAM);
  for (let i = 0; i < 10; i++) add('failed', 'Explore', { failure: { kind: 'limit', ...(i === 3 && { resetsAt: 5 }) } });
  show();
  tracker.text('I could not start the agents. Shall I try again later?');
  tracker.turnEnded(false);
  assert.equal(run().state, 'working', 'the lead may hear of it only now, and go on');
  await pause(80);
  assert.deepEqual([run().state, run().failure, run().problem], ['failed', { kind: 'limit', resetsAt: 5, agents: 10 }, '10 agents reached the token limit (429), so step 1 has no result']);
  assert.match(run().summary!, /Shall I try again/);
  assert.deepEqual(info, ['/build stopped: 10 agents reached the token limit (429), so step 1 has no result. You can resume it under Runs.']);
});

test('agents lost: a run whose agents all stopped before they were ever seen at work does not stay at work forever', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  // The turn is over before the first news about the agents, as that is only sent a few times a second.
  tracker.turnEnded(false);
  add('failed', 'Explore', { failure: LIMIT });
  show();
  assert.equal(run().state, 'working');
  await pause(100);
  assert.equal(run().state, 'failed');
});

test('agents lost: a lead that goes on by itself after its agents were stopped is not cut off', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('failed', 'Explore', { failure: LIMIT });
  show();
  tracker.turnEnded(false);
  await pause(20);
  tracker.turnStarted(); // it hears of them now
  await pause(80);
  assert.equal(run().state, 'working');
  add('running', 'Explore');
  show();
  assert.deepEqual([run().state, lostAgents(run())], ['working', []]);
});

test('agents lost: some of a step are lost, and the run goes on and is done, but it keeps them', () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('failed', 'Explore', { failure: LIMIT });
  add('completed', 'Explore');
  show();
  add('completed', 'dev');
  show();
  assert.match(tracker.finishCard('Done.'), /But 1 agent reached the token limit \(429\), and no other agent has done their work: "Part 0"\. If you know[^]*Otherwise tell the user what is missing\./);
  tracker.turnEnded(false);
  assert.deepEqual([run().state, lostAgents(run()).map((a) => a.title)], ['done', ['Part 0']]);
});

test('agents lost: one that is started again and finishes makes up for it', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('failed', 'Explore', { failure: LIMIT });
  add('failed', 'Explore', { failure: LIMIT });
  show();
  await pause(5);
  const again = add('running', 'Explore');
  show();
  assert.equal(lostAgents(run()).length, 1, 'one is on its way again');
  Object.assign(again, { status: 'completed', endedAt: Date.now() });
  add('completed', 'Explore');
  add('completed', 'dev');
  show();
  assert.equal(tracker.finishCard('Done.').includes('But'), false);
  tracker.turnEnded(false);
  assert.deepEqual([run().state, lostAgents(run())], ['done', []]);
});

test('agents lost: an agent of another role makes up for nothing', () => {
  const at = (id: string, name: string, status: RunAgent['status'], begun: number): RunAgent => ({
    id,
    name,
    title: id,
    status,
    started: begun,
    ended: begun + 1,
    step: 0,
    ...(status === 'failed' && { failure: LIMIT }),
  });
  const agents = [at('test', 'crew:tester', 'failed', 1), at('review', 'reviewer', 'completed', 5)];
  assert.equal(lostAgents({ agents }).length, 1);
  assert.equal(hasNoResult({ agents }, 0), false, 'the step has the result of the other one');
  assert.equal(lostAgents({ agents: [...agents, at('again', 'tester', 'completed', 9)] }).length, 0);
});

test('agents lost: after the user lets it go on, what stopped agents before does not fail it again', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('failed', 'Explore', { failure: LIMIT });
  show();
  tracker.turnEnded(false);
  await pause(80);
  assert.equal(run().state, 'failed');
  tracker.requested('Do it yourself, without agents', TEAM);
  assert.equal(run().state, 'working');
  tracker.turnEnded(false);
  assert.deepEqual([run().state, run().failure], ['waiting', undefined]);
});

test('agents lost: an agent that another agent started counts too, and is let go once that one has a new one', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  const outer = add('running', 'Explore');
  add('failed', 'helper', { failure: LIMIT, parent: outer.id });
  show();
  assert.deepEqual(
    lostAgents(run()).map((a) => a.name),
    ['helper'],
  );
  await pause(5);
  add('completed', 'helper', { parent: outer.id });
  show();
  assert.deepEqual([lostAgents(run()), run().others], [[], undefined]);
});

test('agents lost: a lead that was stopped by the user, or had an error itself, is told as before', () => {
  const a = lead();
  a.tracker.requested('Go', TEAM);
  a.add('failed', 'Explore', { failure: LIMIT });
  a.show();
  a.tracker.turnEnded(true);
  assert.equal(a.run().state, 'suspended');
  const b = lead();
  b.tracker.requested('Go', TEAM);
  b.add('failed', 'Explore', { failure: LIMIT });
  b.show();
  b.tracker.turnEnded(false, 'You hit the limit', LIMIT);
  assert.deepEqual([b.run().failure, b.run().problem, b.info], [LIMIT, 'You hit the limit', []]);
});

// ---- what the user hears

const PLACE: AskPlace = { on: 'slack', channel: 'C1', name: 'builds', person: 'U1', personName: 'Kim' };
const START = new Date(2026, 11, 25, 9, 0).getTime();
const MIN = 60_000;
const agent = (n: number, more: Partial<RunAgent> = {}): RunAgent => ({
  id: `a${n}`,
  name: 'Explore',
  title: `Step 1: part ${n}`,
  status: 'failed',
  started: START - 1000,
  ended: START,
  step: 0,
  failure: LIMIT,
  ...more,
});
const many = (n: number, more: Partial<RunAgent> = {}) => Array.from({ length: n }, (_, i) => agent(i + 1, more));
const LABEL = '[app · /build: Add a login · 1a2b3c4d]';

function mac(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lost-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new RunStore(path.join(dir, 'runs'));
  const world = {
    now: START,
    place: PLACE as AskPlace | undefined,
    offline: false,
    posts: [] as string[],
    alerts: [] as string[],
    said: undefined as string | undefined,
    resumed: [] as (string | undefined)[],
    others: [] as string[],
    answered: false,
    live: 'here' as ListedRun['live'],
  };
  const open = () => {
    const w = new RunNotices({
      dir: path.join(dir, 'notices'),
      runs: () => store.list('/projects/app', () => true).map((r) => ({ ...r, live: world.live })),
      isInChat: () => true,
      chatBusy: () => false,
      place: () => world.place,
      messenger: async () => ({
        post: async (_c, text) => {
          if (world.offline) throw new Error('offline');
          return String(world.posts.push(text));
        },
        replyBy: async (_p, _c, _t, after) => (world.said && Number(after) <= world.posts.length ? { text: world.said, ts: '99' } : undefined) as never,
      }),
      ask: () => new Promise(() => {}),
      resume: async (_id, model) => void world.resumed.push(model),
      model: async (_run, word) => ({ found: word === 'sonnet' ? { value: 'sonnet', label: 'Sonnet' } : undefined, known: [] }),
      otherAgents: () => world.others,
      tell: () => {},
      alert: (text) => world.alerts.push(text),
      answered: () => world.answered,
      problem: () => {},
      now: () => world.now,
    });
    t.after(() => w.dispose());
    return w;
  };
  const save = (more: Partial<Run>) =>
    store.save({
      id: '1a2b3c4d-1',
      workflow: '/build',
      steps: TEAM.steps,
      at: 0,
      state: 'working',
      title: 'Add a login',
      request: 'Add a login',
      agent: 'claude',
      folder: '/projects/app',
      agents: [],
      started: START - 10 * MIN,
      updated: START,
      ...more,
    });
  return { world, open, save };
}

test('agents lost: ten at once are one message, a minute later, and the run is not called failed', async (t) => {
  const { world, open, save } = mac(t);
  const [a, b] = [open(), open()];
  save({ agents: many(10) });
  await a.tick();
  assert.deepEqual([world.posts, world.alerts], [[], []], 'the lead may start them again at once');
  world.now += MIN;
  for (let i = 0; i < 3; i++) await Promise.all([a.tick(), b.tick()]);
  assert.deepEqual(world.posts, [
    `${LABEL}\n\n10 of its agents reached the token limit (429), and no other agent has done their work since: “Step 1: part 1”, “Step 1: part 2”, “Step 1: part 3” and 7 more.\n\nThe run goes on. If it has to stop because of this, I tell you here how to continue it.`,
  ]);
  assert.deepEqual(world.alerts, ['/build: 10 agents reached the token limit (429). The run goes on without them: Add a login']);
  // More of the same are no news for an hour, however far away the reset is.
  world.now += 10 * MIN;
  save({ agents: [...many(10), agent(11, { ended: world.now - 2 * MIN })], updated: world.now });
  await a.tick();
  assert.equal(world.posts.length, 1);
  world.now += 60 * MIN;
  save({ agents: [...many(10), agent(12, { ended: world.now - 2 * MIN })], updated: world.now });
  await a.tick();
  assert.equal(world.posts.length, 2);
  assert.match(world.posts[1], /1 of its agents reached[^“]*“Step 1: part 12”\./);
});

test('agents lost: a reset time is said while it is ahead, and more agents that stop are told again after an hour', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  const resetsAt = new Date(2026, 11, 25, 14, 0).getTime();
  const failure = { kind: 'limit' as const, resetsAt };
  save({ state: 'waiting', agents: many(1, { failure }) });
  world.now += MIN;
  await w.tick();
  assert.match(world.posts[0], /The limit resets on Fri 25 Dec at 14:00\. The run waits for you now\./);
  world.now += 30 * MIN;
  save({ state: 'waiting', agents: [...many(1, { failure }), agent(2, { failure, ended: world.now - 2 * MIN })], updated: world.now });
  await w.tick();
  assert.equal(world.posts.length, 1);
  world.now += 6 * 60 * MIN;
  save({ state: 'waiting', agents: [...many(1, { failure }), agent(3, { failure, ended: world.now - 2 * MIN })], updated: world.now });
  await w.tick();
  assert.equal(world.posts.length, 2);
  assert.doesNotMatch(world.posts[1], /resets on/, 'that is over');
});

test('agents lost: made up for within the minute, it is no news at all', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ agents: [agent(1), agent(1, { id: 'b', status: 'completed', started: START + 1, ended: START + 2, failure: undefined })] });
  world.now += 5 * MIN;
  await w.tick();
  assert.deepEqual([world.posts, world.alerts], [[], []]);
});

test('agents lost: a run that is called done without them says so', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ state: 'done', ended: START, agents: many(2) });
  world.now += MIN;
  await w.tick();
  assert.match(world.posts[0], /2 of its agents reached the token limit[^]*The run is marked as done, so check what they were to do before you rely on it\.$/);
  assert.deepEqual(world.alerts, ['/build: 2 agents reached the token limit (429). The run is marked as done without their work: Add a login']);
});

test('agents lost: a run that failed over them can go on with another model from the message, and they are not told twice', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ state: 'failed', ended: START, agents: many(3), failure: { ...LIMIT, agents: 3 }, problem: 'x' });
  world.now += MIN;
  await w.tick();
  assert.equal(
    world.posts[0].split(' Or write')[0],
    `${LABEL}\n\nIt failed: 3 of its agents reached the token limit (429), and the step they worked on has no result.\n\nOpen Runs in VS Code to read more and to resume it.\n\nTo continue now with another Claude model, reply “continue with” and its name, such as “continue with sonnet”.`,
  );
  assert.deepEqual(world.alerts, ['/build stopped, as 3 of its agents reached the token limit (429): Add a login']);
  world.said = 'continue with sonnet';
  world.now += MIN;
  await w.tick();
  assert.deepEqual(world.resumed, ['sonnet']);
  world.said = undefined;
  // It works again, and the lead hasn't started them anew yet.
  save({ agents: many(3), updated: world.now });
  const before = world.posts.length;
  world.now += 5 * MIN;
  await w.tick();
  assert.equal(world.posts.length, before);
});

test('agents lost: another model of the lead is not offered when only agents of another program were stopped', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ state: 'failed', ended: START, agents: many(2, { by: 'Codex' }), failure: { ...LIMIT, agents: 2 } });
  world.now += MIN;
  await w.tick();
  assert.doesNotMatch(world.posts[0], /continue with/);
});

test('agents lost: without a chat app it is told in VS Code only, and one that can’t be reached is tried again without a second notification', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  world.place = undefined;
  save({ agents: many(2, { failure: { kind: 'signIn' } }) });
  world.now += MIN;
  await w.tick();
  await w.tick();
  assert.deepEqual([world.posts.length, world.alerts], [0, ['/build: 2 agents could not sign in. The run goes on without them: Add a login']]);
  world.place = PLACE;
  world.offline = true;
  save({ agents: [...many(2, { failure: { kind: 'signIn' } }), agent(3)] });
  await w.tick();
  world.offline = false;
  world.now += MIN;
  await w.tick();
  assert.deepEqual([world.posts.length, world.alerts.length], [1, 2]);
  assert.match(world.posts[0], /1 of its agents reached the token limit/);
});

test('agents lost: whoever goes on with the run learns whose work is missing', () => {
  const run = {
    id: 'r',
    workflow: '/build',
    steps: TEAM.steps,
    at: 1,
    state: 'failed',
    title: 'x',
    request: 'x',
    agent: 'claude',
    folder: '/p',
    started: 1,
    updated: 1,
    model: 'sonnet',
  } as unknown as Run;
  run.agents = [agent(1), agent(2, { by: 'Codex' })];
  assert.match(
    resumeNote(run),
    /2 agents reached the token limit \(429\), and no other agent has done their work since: "Step 1: part 1", "Step 1: part 2"\. Look whether[^]*give what is missing to new agents, under the same descriptions\. The user chose the model sonnet/,
  );
  assert.doesNotMatch(resumeNote({ ...run, agents: [agent(2, { by: 'Codex' })] }), /chose the model/);
  assert.doesNotMatch(resumeNote({ ...run, agents: [] }), /no other agent|chose the model/);
  assert.match(handoverNote(run, ''), /1\. Search \(NOT done: its agents were stopped\)\n2\. Write \(it stopped here\)[^]*Work that is missing, as 2 agents reached/);
  assert.match(statusOf([{ ...run, thisProject: true }]), /Work that is missing: 2 agents reached the token limit \(429\)/);
  assert.equal(lostText([agent(1), agent(2, { failure: { kind: 'billing' } })]), '1 agent reached the token limit (429), and 1 agent stopped over a problem with the billing of the account');
});

test('agents lost: the Runs page shows such a run as completed with work missing, not as a success', async (t) => {
  const run = (id: string, agents: RunAgent[]): ListedRun => ({
    id,
    workflow: '/build',
    steps: TEAM.steps,
    at: 1,
    state: 'done',
    title: id,
    request: id,
    agent: 'claude',
    folder: '/p',
    started: 1,
    updated: 1,
    ended: START,
    thisProject: true,
    agents,
  });
  const p = await openHub('runs', {
    'accounts.signedIn': () => [],
    'agents.list': () => ({ agents: [], projectDir: '', userDir: '' }),
    'workflows.list': () => ({ workflows: [], projectDir: '', userDir: '' }),
    'workflows.teamSettings': () => [],
    'workflows.asking': () => ({ connected: {}, places: {} }),
    'workflows.ready': () => [],
    'workflows.teamTrack': () => true,
    'runs.list': () => [run('bad', [agent(1), agent(2, { step: 1, name: 'dev', status: 'completed', failure: undefined })]), run('good', [])],
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(10);
  assert.deepEqual(
    p.all('.entry .runState').map((x) => [x.className, x.textContent]),
    [
      ['runState failed', 'Completed, work missing'],
      ['runState done', 'Completed'],
    ],
  );
  p.$('[data-key="open.bad"]').click();
  await p.settle(10);
  assert.equal(p.text('.runDetails .note.error'), '1 agent reached the token limit (429), and no other agent has done their work since: Step 1: part 1');
  assert.ok(p.all('.reportTiles > div').some((x) => x.textContent === 'Agents stopped, work missing1'));
  p.$('[data-key="runs.part.steps.bad"]').click();
  await p.settle(10);
  assert.match(p.text('.runPart'), /1\. Search\s*No result/);
  p.$('[data-key="runs.part.agents.bad"]').click();
  await p.settle(10);
  assert.match(p.text('.runAgents'), /Failed, token limit \(429\)/);
});

// ---- found in the review of PR #15

/** An agent of a run, in the order of `begun`. */
const at = (id: string, status: RunAgent['status'], begun: number, more: Partial<RunAgent> = {}): RunAgent => ({
  id: `${id} ${begun}`,
  name: 'dev',
  title: id,
  status,
  started: begun,
  ended: begun + 1,
  step: 0,
  ...(status === 'failed' && { failure: LIMIT }),
  ...more,
});
const titles = (agents: RunAgent[]) => lostAgents({ agents }).map((a) => a.title);

test('agents lost: parts that fail, are tried again and fail again count once, and one that finishes clears all its tries', () => {
  const parts = ['A', 'B', 'C'];
  const twice = [...parts.map((x) => at(x, 'failed', 1)), ...parts.map((x) => at(x, 'failed', 5))];
  assert.deepEqual(
    lostAgents({ agents: twice }).map((a) => [a.title, a.started]),
    [
      ['A', 5],
      ['B', 5],
      ['C', 5],
    ],
    'the last try counts, for the time of the reset',
  );
  assert.deepEqual(titles([...twice, ...parts.map((x) => at(x, 'completed', 9))]), []);
  assert.deepEqual(titles([...twice, at('B', 'completed', 9)]), ['A', 'C']);
  // Those that worked at the same time are not tries of each other, whatever they are called.
  assert.equal(titles([1, 1, 2].map((begun, i) => at('Explore', 'failed', begun, { id: `x${i}` }))).length, 3);
});

test('agents lost: who makes up for whom', () => {
  const lost = [at('A', 'failed', 1), at('B', 'failed', 1)];
  assert.deepEqual(titles([...lost, at('b', 'completed', 5, { name: 'reviewer' })]), ['A'], 'the same title counts for any role');
  assert.deepEqual(titles([...lost, at('Both', 'completed', 5)]), ['B'], 'another title of the same role counts for one');
  assert.deepEqual(titles([...lost, at('Both', 'running', 5), at('A', 'running', 6)]), [], 'whoever clearly does the same work is not used up for something else');
  assert.deepEqual(titles([...lost, at('A', 'completed', 5, { step: 1 })]), ['A', 'B'], 'the agents of another step do their own work');
  // One that is resumed keeps its ID, but may be called something else then.
  assert.deepEqual(titles([at('A', 'failed', 1, { id: 'one' }), at('Go on', 'completed', 5, { id: 'one', name: 'other' })]), []);
  assert.deepEqual(titles([at('A', 'failed', 5), at('A', 'completed', 1)]), ['A'], 'one from before makes up for nothing');
  assert.deepEqual(notMadeUpFor([at('A', 'failed', 1, { failure: undefined }), at('B', 'stopped', 1)]), [], 'what failed for no known reason is for the lead');
});

test('agents lost: a limit counts first, with the last reset', () => {
  const lost = [
    at('A', 'failed', 1, { failure: { kind: 'billing' } }),
    at('B', 'failed', 1, { failure: { kind: 'limit', resetsAt: 7 } }),
    at('C', 'failed', 1, { failure: { kind: 'limit', resetsAt: 9 } }),
  ];
  assert.deepEqual(failureOfLost(lost), { kind: 'limit', resetsAt: 9, agents: 2 });
  assert.deepEqual(failureOfLost(lost.slice(0, 1)), { kind: 'billing', agents: 1 });
});

test('agents lost: a step has no result only if none of its agents finished', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  for (let i = 0; i < 4; i++) add('completed', 'Explore', { startedAt: 1 + i, endedAt: 2 + i });
  add('failed', 'Explore', { failure: LIMIT });
  show();
  tracker.turnEnded(false);
  await pause(80);
  assert.deepEqual([run().state, run().problem], ['failed', '1 agent reached the token limit (429), so part of step 1 is missing']);
  assert.equal(hasNoResult(run(), 0), false);
  assert.match(handoverNote({ ...run(), at: 1 }, ''), /1\. Search \(done, but part of it is missing\)/);
});

test('agents lost: only the lead can say that the last step is done after its agents were stopped, not a question of the user', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('completed', 'Explore');
  add('failed', 'dev', { failure: LIMIT });
  show();
  tracker.turnEnded(false);
  await pause(80);
  assert.equal(run().state, 'failed');
  tracker.requested('What happened?', TEAM);
  tracker.text('A limit stopped the last agent.');
  tracker.turnEnded(false);
  assert.equal(run().state, 'waiting');
  tracker.resume({ ...run(), state: 'suspended' });
  tracker.turnEnded(false);
  assert.equal(run().state, 'waiting');
  tracker.requested('Then finish it without that', TEAM);
  tracker.finishCard('Done without it.');
  tracker.turnEnded(false);
  assert.equal(run().state, 'done');
});

test('agents lost: a lead that did the work itself waits for the user, and is not failed and started over', async () => {
  const { tracker, add, show, run, info } = lead();
  tracker.requested('Go', TEAM);
  tracker.edited('/p/before.ts', null);
  await pause(3);
  add('failed', 'Explore', { failure: LIMIT });
  show();
  await pause(3);
  tracker.edited('/p/a.ts', null);
  tracker.turnEnded(false);
  assert.deepEqual([run().state, run().failure], ['waiting', undefined]);
  assert.deepEqual(info, ['/build waits for you: 1 agent reached the token limit (429), so step 1 has no result. Files were changed after that, so look whether that work is done.']);
});

test('agents lost: the lead can say that nothing is missing, but only once it was told what is', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('failed', 'Explore', { failure: LIMIT });
  add('completed', 'dev');
  show();
  const tool = ourTools({ board: tracker } as never, 'copilot').find((x) => x.name === 'board_finish_card')!;
  const calls = new TextCalls({ tools: () => [tool], shown: () => () => {}, ask: async () => ({ answer: 'yes' }), readOnly: () => false, changed: () => {} });
  const finish = async (more: object) => (calls.call({ tool: 'board_finish_card', input: { summary: 'Done.', ...more } }), calls.answers());
  // An agent that writes its calls as text normally hears nothing back from this one.
  assert.match((await finish({ nothing_missing: true }))!, /But 1 agent reached the token limit \(429\), and no other agent has done their work: "Part 0"[^]*`nothing_missing`/);
  assert.deepEqual([run().nothingMissing, lostAgents(run()).length], [undefined, 1]);
  assert.equal(await finish({ nothing_missing: true }), undefined);
  assert.deepEqual([run().state, run().nothingMissing, lostAgents(run())], ['done', true, []]);
  assert.match((await finish({}))!, /But 1 agent/, 'it may take that back');
});

test('agents lost: one of Codex or Grok that goes on under the same ID and finishes is not failed any more', async () => {
  let tasks: TaskInfo[] = [];
  const { tracker, run } = lead();
  const s = new Subagents(codexSubagents, (t) => tracker.tasks((tasks = t)));
  const child = (state: object, title?: string) => s.child({ sessionId: 'c', title, state } as never, undefined);
  tracker.requested('Go', { ...TEAM, steps: [{ title: 'Search', agents: [] }] });
  child({ state: 'running' }, 'Step 1: Explore');
  child({ state: 'idle', stopReason: 'error', problem: 'rate_limit_exceeded' });
  await pause(320);
  assert.deepEqual([run().agents.map((a) => [a.status, a.failure]), lostAgents(run()).length], [[['failed', LIMIT]], 1]);
  child({ state: 'running' });
  await pause(320);
  assert.deepEqual([tasks[0].failure, run().agents[0].status, lostAgents(run())], [undefined, 'running', []]);
  child({ state: 'idle', stopReason: 'end_turn' });
  await pause(320);
  assert.deepEqual([run().agents.length, run().agents[0].status, run().agents[0].failure], [1, 'completed', undefined]);
});

test('agents lost: a reason that comes after the news of the failure still counts', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  const a = add('failed', 'Explore');
  show();
  assert.deepEqual(lostAgents(run()), []);
  a.failure = LIMIT;
  show();
  assert.equal(lostAgents(run()).length, 1);
  tracker.end('suspended');
  Object.assign(a, { status: 'running' });
  show();
  assert.equal(run().agents[0].status, 'failed', 'one that is suspended stays as it is');
});

test('agents lost: what an agent of an agent left counts only until that one has finished, or was replaced', async () => {
  const start = () => {
    const l = lead();
    l.tracker.requested('Go', TEAM);
    const outer = l.add('running', 'Explore', { title: 'Outer' });
    const inner = l.add('failed', 'helper', { failure: LIMIT, parent: outer.id });
    l.show();
    assert.equal(lostAgents(l.run()).length, 1);
    return { ...l, outer, inner };
  };
  const a = start();
  Object.assign(a.outer, { status: 'completed', endedAt: Date.now() });
  a.show();
  assert.deepEqual(lostAgents(a.run()), []);
  // It failed too: its own failure says it all.
  const b = start();
  Object.assign(b.outer, { status: 'failed', endedAt: Date.now(), failure: LIMIT });
  b.show();
  assert.deepEqual(
    lostAgents(b.run()).map((x) => x.title),
    ['Outer'],
  );
  // It failed for a reason that isn't known, and then another one did its work.
  const c = start();
  Object.assign(c.outer, { status: 'failed', endedAt: Date.now() });
  c.show();
  assert.equal(lostAgents(c.run()).length, 1);
  await pause(3);
  c.add('completed', 'Explore', { title: 'Outer' });
  c.show();
  assert.deepEqual(lostAgents(c.run()), []);
});

test('agents lost: agents of no step from earlier work of the conversation, or from after the run was done, are not of this run', async () => {
  const { tracker, add, show, run } = lead();
  add('failed', 'helper', { failure: LIMIT });
  await pause(3);
  tracker.requested('Go', TEAM);
  add('running', 'Explore');
  show();
  assert.equal(run().others, undefined);
  const own = add('failed', 'helper', { failure: LIMIT });
  show();
  assert.equal(run().others?.length, 1);
  // The user lets it go on, and knows of it.
  tracker.end('suspended');
  tracker.resume(run());
  assert.equal(run().others, undefined);
  own.startedAt = 1;
  add('completed', 'dev');
  show();
  tracker.finishCard('Done.');
  add('failed', 'helper', { failure: LIMIT });
  show();
  assert.equal(run().others, undefined);
});

test('agents lost: a run that is about to fail says so, and fails at once if the conversation is left', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('failed', 'Explore', { failure: LIMIT });
  show();
  tracker.turnEnded(false);
  assert.deepEqual([run().state, run().failsAt! > Date.now()], ['working', true]);
  tracker.turnStarted();
  assert.equal(run().failsAt, undefined);
  tracker.turnEnded(false);
  const last = tracker.run!;
  assert.ok(last.failsAt);
  let saved: Run | undefined;
  (tracker as any).host.save = (r: Run) => (saved = r);
  tracker.left();
  assert.deepEqual([saved!.state, saved!.failure, saved!.failsAt], ['failed', { kind: 'limit', agents: 1 }, undefined]);
  // The user's own suspend is one.
  const b = lead();
  b.tracker.requested('Go', TEAM);
  b.add('failed', 'Explore', { failure: LIMIT });
  b.show();
  b.tracker.turnEnded(false);
  b.tracker.end('suspended');
  assert.deepEqual([b.run().state, b.run().failsAt], ['suspended', undefined]);
});

test('agents lost: Claude’s agents are told before the end of the turn, so that a refusal at once doesn’t make a second run', () => {
  const s = new ClaudeSession({ cwd: '/p', permissionMode: 'ask', claudePath: '', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined }) as any;
  const { tracker, saved } = lead();
  tracker.requested('Go', { ...TEAM, steps: [{ title: 'Search', agents: ['general-purpose'] }] });
  tracker.startCard('Go');
  const seen: string[] = [];
  s.on('tasks', (x: TaskInfo[]) => (seen.push(`tasks ${x[0].status}`), tracker.tasks(x)));
  s.on('turnEnd', () => (seen.push('turnEnd'), tracker.turnEnded(false)));
  for (const m of [started('a', 't1'), ...failed('a', ERROR('rate_limit', 429)), { type: 'result', subtype: 'success', is_error: false, result: 'x' }]) s.handle(m);
  assert.deepEqual(seen, ['tasks failed', 'turnEnd']);
  assert.equal(new Set(saved.map((r) => r.id)).size, 1);
  tracker.left();
});

// ---- limits of Claude

test('agents lost: the reset time is that of a limit that counts for the agent, and only while it is reached', () => {
  let now = 1_000_000;
  const l = new Limits(() => now);
  const say = (status: string, rateLimitType?: string, inSeconds = 0) =>
    l.reported({ status, ...(rateLimitType && { rateLimitType }), ...(inSeconds && { resetsAt: now / 1000 + inSeconds }) } as never);
  say('rejected', 'seven_day_opus', 9000);
  assert.deepEqual(l.failure('claude-sonnet-4-5'), LIMIT, 'a limit of Opus stops no Sonnet');
  assert.deepEqual(l.failure(), LIMIT, 'nobody knows which model that was');
  assert.deepEqual(l.failure('claude-opus-5'), { kind: 'limit', resetsAt: now + 9_000_000 });
  say('rejected', 'five_hour', 3600);
  assert.deepEqual(l.failure('claude-sonnet-4-5'), { kind: 'limit', resetsAt: now + 3_600_000 });
  assert.deepEqual(l.failure('claude-opus-5'), { kind: 'limit', resetsAt: now + 9_000_000 }, 'the last of both');
  say('allowed');
  assert.ok(l.failure('claude-sonnet-4-5').resetsAt, 'that may have been another model');
  say('allowed', 'five_hour');
  assert.deepEqual(l.failure('claude-sonnet-4-5'), LIMIT);
  assert.ok(l.failure('claude-opus-5').resetsAt);
  now += 11 * MIN;
  assert.deepEqual(l.failure('claude-opus-5'), LIMIT, 'that was too long ago');
});

test('agents lost: the model of Claude’s subagent is known from its error or its last message', async () => {
  const { seen, say } = claude();
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const wrote = (toolId: string, model: string) => ({ type: 'assistant', parent_tool_use_id: toolId, message: { model, usage: {}, content: [] } });
  say({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day_sonnet', resetsAt } });
  say(started('a', 't1'), ...failed('a', ERROR('rate_limit', 429)));
  say(started('b', 't2'), wrote('t2', 'claude-opus-5'), errorMessage('t2', 'rate_limit'), ...failed('b', 'It broke'));
  say(started('c', 't3'), wrote('t3', 'claude-sonnet-4-5'), errorMessage('t3', 'rate_limit'), ...failed('c', 'It broke'));
  await pause(320);
  const known = { kind: 'limit', resetsAt: resetsAt * 1000 };
  assert.deepEqual(
    seen.tasks.map((t) => t.failure),
    [known, LIMIT, known],
  );
});

test('agents lost: a 429 of Claude is known without its type, and from the second news about the end', async () => {
  const { seen, say } = claude();
  say(started('a', 't1'), ...failed('a', 'Agent terminated early due to an API error: API Error: 429 Slow down'));
  const end = (summary: string) => ({ type: 'system', subtype: 'task_notification', task_id: 'b', status: 'failed', output_file: '', summary });
  say(started('b', 't2'), { type: 'system', subtype: 'task_updated', task_id: 'b', patch: { status: 'failed', end_time: 1 } }, end(ERROR('rate_limit', 429)));
  await pause(320);
  assert.deepEqual(
    seen.tasks.map((t) => t.failure),
    [LIMIT, LIMIT],
  );
});

test('agents lost: the wait of a subagent is told once for each attempt', () => {
  const { seen, say } = claude();
  const retry = (agent_id: string, attempt: number) => ({
    type: 'tool_progress',
    parent_tool_use_id: 't1',
    subagent_retry: { agent_id, attempt, max_retries: 10, retry_delay_ms: 3600_000, error_status: 429, error_category: 'rate_limit' },
  });
  say(retry('a', 1), retry('a', 1), retry('a', 1));
  assert.equal(seen.waits.length, 1);
  say(retry('b', 1), retry('a', 2));
  assert.equal(seen.waits.length, 3);
});

// ---- the words of the other programs

test('agents lost: a limit is read from the error of a program, not from something that is only named after one', () => {
  for (const x of [
    'API error (status 429): slow down',
    'HTTP/1.1 429 Too Many Requests',
    'rate_limit_exceeded',
    'Error code: rate_limit_error',
    'RateLimitError: Rate limit reached for gpt-6',
    'usage_limit_reached',
    'You have hit your rate limit',
    "You've hit your usage limit. Upgrade or try again later.",
    'Usage limit reached. It resets at 5 PM',
    'You exceeded your current quota, please check your plan and billing details.',
    'insufficient_quota',
    'Individual quota reached',
    '8 RESOURCE_EXHAUSTED: Quota exceeded for this model',
    'You have exceeded your premium request allowance.',
    'You have reached your weekly limit',
  ])
    assert.equal(kindIn(x), 'limit', x);
  for (const x of ['401 Unauthorized', 'Unauthorized (401)']) assert.equal(kindIn(x), 'signIn', x);
  for (const x of [
    'Could not read src/rate-limit.ts',
    'rate-limit.ts:429 has a syntax error',
    'I added a rate limit of 100 requests a minute',
    'The rate limiter test failed',
    'It broke after 4290 ms',
    'Unauthorized access to the folder',
    'disk quota settings not found',
  ])
    assert.equal(kindIn(x), undefined, x);
});

test('agents lost: what a failed subagent itself wrote is not taken for the reason', async () => {
  let tasks: TaskInfo[] = [];
  const s = new Subagents(copilotSubagents, (t) => (tasks = t));
  const text = (t: string) => [{ type: 'content', content: { type: 'text', text: t } }];
  const call = (id: string, more: object = {}) => ({ toolCallId: id, rawInput: { agent_type: 'explore', prompt: 'Look', ...more } }) as any;
  // In the background: its last words come with a call that reads them.
  s.called(call('x', { mode: 'background' }), undefined);
  s.finished({ ...call('x'), status: 'completed', content: text('Agent started in background with agent_id: x1. You can go on.') } as any);
  const isBackground = tasks.length === 0 || tasks[0].status === 'running';
  s.finished({
    toolCallId: 'r',
    rawInput: { agent_id: 'x1' },
    status: 'completed',
    content: text('Agent x1, status: failed\n[Turn 1]\nYou have hit your rate limit, says the API that I tested'),
  } as any);
  s.allEnded('stopped');
  assert.ok(isBackground);
  assert.deepEqual([tasks[0].status, tasks[0].failure], ['failed', undefined]);
  // A session of its own.
  const c = new Subagents(codexSubagents, (t) => (tasks = t));
  c.child({ sessionId: 'c', title: 'dev', state: { state: 'running' } } as never, undefined);
  c.said('c', 'The API answered 429 Too Many Requests in my test');
  c.child({ sessionId: 'c', state: { state: 'idle', stopReason: 'error' } } as never, undefined);
  c.allEnded('stopped');
  assert.deepEqual(tasks[0].failure, { kind: 'other' });
  assert.match(tasks[0].report!, /429/);
});

// ---- when the user hears it

test('agents lost: the end of a run with work missing is always told, with all of it, also after an earlier message', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  const failure = { kind: 'limit' as const, resetsAt: START + 5 * 24 * 60 * MIN };
  save({ agents: many(1, { failure }) });
  world.now += MIN;
  await w.tick();
  assert.equal(world.posts.length, 1);
  world.now += 10 * MIN;
  save({ state: 'done', ended: world.now, agents: many(4, { failure }), updated: world.now });
  await w.tick();
  assert.equal(world.posts.length, 1, 'the lead may still say that nothing is missing');
  world.now += MIN;
  for (let i = 0; i < 3; i++) await w.tick();
  assert.equal(world.posts.length, 2);
  assert.match(world.posts[1], /4 of its agents reached[^]* and 1 more\.[^]*The run is marked as done/);
  assert.equal(world.alerts.length, 2);
});

test('agents lost: what stops them after the user let it go on is news again', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ state: 'failed', ended: START, agents: many(1), failure: { ...LIMIT, agents: 1 } });
  world.now += MIN;
  await w.tick();
  assert.equal(world.posts.length, 1);
  world.now += 10 * MIN;
  save({ agents: [...many(1), agent(2, { ended: world.now - 2 * MIN })], updated: world.now });
  await w.tick();
  assert.match(world.posts[1] ?? '', /1 of its agents[^]*part 2[^]*The run goes on/);
});

test('agents lost: “the run goes on” is held back while the run is about to fail', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  world.now += 2 * MIN;
  save({ agents: many(2), failsAt: world.now + 30_000, updated: world.now });
  await w.tick();
  world.now += 31_000;
  await w.tick();
  assert.deepEqual([world.posts, world.alerts], [[], []]);
  world.now += MIN;
  await w.tick();
  assert.equal(world.posts.length, 1, 'something went wrong with that, so it is told after all');
});

test('agents lost: a run in the background is not shown twice, and one from a workflow’s channel is answered there', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ state: 'done', ended: START, agents: many(2), background: 'copy' });
  world.now += MIN;
  await w.tick();
  assert.deepEqual([world.posts.length, world.alerts], [1, []]);
  save({ id: '2b2b3c4d-1', state: 'failed', ended: START, agents: many(2), failure: { ...LIMIT, agents: 2 }, background: 'copy' });
  world.now += MIN;
  await w.tick();
  assert.deepEqual([world.posts.length, world.alerts], [2, []]);
  world.answered = true;
  save({ id: '3b2b3c4d-1', state: 'done', ended: START, agents: many(2) });
  await w.tick();
  assert.deepEqual([world.posts.length, world.alerts.length], [2, 1]);
});

test('agents lost: the notification in VS Code doesn’t come again after a reload while the chat app can’t be reached', async (t) => {
  const { world, open, save } = mac(t);
  world.offline = true;
  save({ state: 'done', ended: START, agents: many(2) });
  save({ id: '2b2b3c4d-1', state: 'failed', ended: START, agents: many(2), failure: { ...LIMIT, agents: 2 } });
  world.now += MIN;
  const a = open();
  await a.tick();
  assert.equal(world.alerts.length, 2);
  a.dispose();
  world.now += MIN;
  world.offline = false;
  await open().tick();
  assert.deepEqual([world.alerts.length, world.posts.length], [2, 2]);
});

test('agents lost: a late message about a failure doesn’t promise a reset that is over', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  world.now += 60 * MIN;
  save({ state: 'failed', ended: START, agents: many(1), failure: { kind: 'limit', resetsAt: START + 30 * MIN, agents: 1 } });
  await w.tick();
  assert.match(world.posts[0], /It should have reset by now, so I will ask you whether to continue\./);
});

test('agents lost: several agents that wait for the same limit are one message', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  const until = START + 120 * MIN;
  for (const late of [0, 1, 4]) {
    save({ limitUntil: until + late * MIN });
    await w.tick();
  }
  assert.equal(world.posts.length, 1);
  save({ limitUntil: until + 60 * MIN });
  await w.tick();
  assert.equal(world.posts.length, 2);
});

test('agents lost: only the window with the run tells about it, and not a day later', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ agents: many(1) });
  world.now += MIN;
  for (const live of ['elsewhere', undefined] as const) {
    world.live = live;
    await w.tick();
  }
  save({ state: 'done', ended: START, agents: many(1) });
  world.live = 'elsewhere';
  await w.tick();
  assert.deepEqual(world.posts, []);
  world.live = undefined;
  world.now += 24 * 60 * MIN;
  await w.tick();
  assert.deepEqual([world.posts, world.alerts], [[], []]);
  world.now -= 23 * 60 * MIN;
  await w.tick();
  assert.equal(world.posts.length, 1, 'the run is done, so any window may tell it');
  // One that still works, with an agent that was stopped more than a day ago.
  world.live = 'here';
  save({ id: '2b2b3c4d-1', agents: many(1, { ended: world.now - 25 * 60 * MIN }), updated: world.now });
  await w.tick();
  assert.equal(world.posts.length, 1);
});

test('agents lost: the news about a run and its answer in a channel say what is missing', () => {
  const run = { state: 'done' as const, agents: [agent(1)] };
  assert.equal(newsOf(run), 'is done, but 1 agent reached the token limit (429), and no other agent has done their work since');
  assert.equal(doneText({ agents: [] }), 'is done');
  assert.equal(newsOf({ ...run, state: 'failed', problem: 'x' }), 'failed: x');
  assert.equal(newsOf({ ...run, state: 'failed' }), 'failed');
  assert.equal(newsOf({ ...run, state: 'waiting' }), 'is waiting for you');
});

test('agents lost: the resume note says how many it doesn’t name', () => {
  const run = { id: 'r', workflow: '/build', steps: TEAM.steps, at: 1, state: 'failed', title: 'x', request: 'x', agent: 'claude', folder: '/p', started: 1, updated: 1, agents: many(23) } as Run;
  assert.match(resumeNote(run), /"Step 1: part 20" and 3 more, which you can tell from your plan\. Look/);
});
