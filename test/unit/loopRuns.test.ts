import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { LocalBoard } from '@antiphon/core/board/localBoard';
import { WorkTracker, type TrackedTeam } from '@antiphon/core/board/workTracker';
import { handoverNote } from '@antiphon/core/runs/handover';
import { RunStore } from '@antiphon/core/runs/store';
import { compactedNote, resumeNote } from '@antiphon/core/workflows/teamChoice';
import type { ListedRun, Run } from '@antiphon/shared/runs/api';
import { lostAgents } from '@antiphon/shared/runs/lost';
import { isSkipped, itemsOf, loopsOf, ranges, stepText, withoutStep } from '@antiphon/shared/runs/progress';
import { statusOf } from '@antiphon/shared/runs/status';
import type { TaskInfo } from '@antiphon/shared/types';
import type { FlowNode } from '@antiphon/shared/workflows/api';
import { openHub } from '../helpers/hub';

const LIMIT = { kind: 'limit' } as const;
const DEV = ['developer'];
const each = (item: string, list: string, ...inside: FlowNode[]): FlowNode => ({ id: `each-${item}`, kind: 'each', item, list, max: 20, do: inside });
const team = (steps: [id: string, agents?: string[]][], flow: FlowNode[]): TrackedTeam => ({
  name: '/plan-and-build',
  steps: steps.map(([id, agents = DEV]) => ({ id, title: id, agents, ...(id === 'plan' && { makes: 'tasks' }) })),
  flow,
  offBoard: true,
});
/** Superpowers writes a plan with "### Task N: …", the user approves it, and each task is built and reviewed. */
const PLAN = team([['plan'], ['approve', []], ['build'], ['review', ['reviewer']]], [{ step: 'plan' }, { step: 'approve' }, each('task', 'tasks', { step: 'build' }, { step: 'review' })]);

function follow(t: TestContext, what: TrackedTeam, request = 'Build it') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loops-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const store = new RunStore(path.join(dir, 'runs'));
  const tracker = new WorkTracker({ board: () => new LocalBoard(dir), folder: () => dir, info: () => {}, pause: 5, lead: () => ({ agent: 'claude', session: 's' }), save: (r) => store.save(r) });
  let tasks: TaskInfo[] = [];
  let clock = Date.now();
  const begin = (title: string, agentType: string) => {
    const task: TaskInfo = { id: `t${tasks.length}`, kind: 'agent', title, agentType, status: 'running', startedAt: ++clock, steps: [] };
    tasks = [...tasks, task];
    tracker.tasks(tasks);
    return (more: Partial<TaskInfo> = {}) => {
      tasks = tasks.map((x) => (x.id === task.id ? { ...x, status: 'completed', endedAt: ++clock, report: 'Done', ...more } : x));
      tracker.tasks(tasks);
    };
  };
  tracker.requested(request, what);
  return {
    dir,
    tracker,
    begin,
    /** Starts an agent and lets it finish. */
    agent: (title: string, agentType = 'developer', more?: Partial<TaskInfo>) => begin(title, agentType)(more),
    task(n: number, of = 10, build: Partial<TaskInfo> = {}) {
      begin(`Step 3 (task ${n} of ${of}): build part ${n}`, 'developer')(build);
      if (build.status !== 'failed') begin(`Step 4 (task ${n} of ${of}): review part ${n}`, 'reviewer')();
    },
    run: (): ListedRun => store.list(dir, (id) => id === tracker.run?.id)[0],
  };
}

test('ten tasks of a plan: where it is, what is done, and what a usage limit took away', async (t) => {
  const { tracker, begin, agent, task, run } = follow(t, PLAN);
  agent('Step 1: break down the plan', 'developer', { report: '1. Part 1, see docs/plan.md\n2. Part 2' });
  tracker.asked();
  assert.deepEqual([run().at, run().state], [1, 'waiting'], 'the approval comes next');
  tracker.answered();
  for (const n of [1, 2, 3]) task(n);
  task(4, 10, { status: 'failed', failure: LIMIT });
  task(5);
  task(6);
  const stop = begin('Step 3 (task 7 of 10): build part 7', 'developer');

  const r = run();
  assert.equal(stepText(r), 'Step 3 of 4: build, task 7 of 10');
  assert.deepEqual(r.agents.at(-1)!.items, [{ name: 'task', at: 7, of: 10 }]);
  assert.deepEqual(
    lostAgents(r).map((a) => a.title),
    ['Step 3 (task 4 of 10): build part 4'],
    'the developer of the next task did not do it',
  );
  const [loop] = loopsOf(r);
  assert.deepEqual([loop.done, loop.missing, loop.now, loop.of], [[1, 2, 3, 5, 6], [4], 7, 10]);

  // Whoever goes on with it in a new conversation knows all of that, with the list.
  const PLACE =
    /1 to 3, 5 and 6 are done; 4 is missing[^;]*; 7 is the one it is at, in step 3\. Do no item again that is done\.\nWhat the step that made the list `tasks` reported:\n1\. Part 1, see docs\/plan\.md/;
  for (const note of [compactedNote('BRIEF', r), resumeNote(r), handoverNote(r, '')]) assert.match(note, PLACE);
  assert.match(statusOf([r]), /At step 3 of 4: build, task 7 of 10/);

  // It goes on in the run after it was stopped.
  tracker.left();
  stop({ status: 'stopped' });
  assert.equal(run().state, 'suspended');
  tracker.resume(run());
  task(7);
  task(4);
  assert.deepEqual(lostAgents(run()), [], 'done again, it is no longer missing');
  for (const n of [8, 9]) task(n);
  tracker.turnEnded(false);
  assert.equal(run().state, 'waiting', 'after 9 of 10, it is not over');
  tracker.requested('Go on', PLAN);
  task(10);
  tracker.turnEnded(false);
  assert.deepEqual([run().state, run().steps.map((_, i) => isSkipped(run(), i))], ['done', [false, false, false, false]]);
});

test('a limit in the middle of an item stops the run there, and an earlier one does not', async (t) => {
  const { tracker, task, run } = follow(t, PLAN);
  task(1, 3, { status: 'failed', failure: LIMIT });
  task(2, 3);
  task(3, 3, { status: 'failed', failure: LIMIT });
  tracker.turnEnded(false);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([run().state, run().at], ['failed', 2]);
  assert.deepEqual([loopsOf(run())[0].missing, loopsOf(run())[0].now], [[1], 3]);
});

test('a list that is made again begins again', (t) => {
  const { agent, task, run } = follow(t, PLAN);
  agent('Step 1: break down the plan', 'developer', { report: 'First list' });
  task(1, 3);
  agent('Step 1: break down the plan again', 'developer', { report: 'Second list' });
  assert.deepEqual(loopsOf(run()), []);
  task(1, 17);
  const [loop] = loopsOf(run());
  assert.deepEqual([loop.of, loop.report, loop.agents.length], [17, 'Second list', 2]);
});

test('a run is over after the branch that was taken, and the other one was skipped', async (t) => {
  const IF: FlowNode = { id: 'b', kind: 'if', condition: 'it rains', do: [{ step: 'stay' }], else: [{ step: 'go' }] };
  const both = team([['look'], ['stay'], ['go']], [{ step: 'look' }, IF]);
  const states = async (what: TrackedTeam, ...titles: string[]) => {
    const f = follow(t, what);
    for (const title of titles) f.agent(title);
    f.tracker.turnEnded(false);
    return [
      f.run().state,
      f
        .run()
        .steps.flatMap((s, i) => (isSkipped(f.run(), i) ? [s.title] : []))
        .join(),
    ];
  };
  assert.deepEqual(await states(both, 'Step 1: look', 'Step 2: stay'), ['done', 'go']);
  assert.deepEqual(await states(both, 'Step 1: look', 'Step 3: go'), ['done', 'stay']);
  assert.deepEqual(await states(both, 'Step 1: look'), ['waiting', ''], 'one of the two has to come');
  const maybe = team([['look'], ['stay']], [{ step: 'look' }, { ...IF, else: [] } as FlowNode]);
  assert.deepEqual(await states(maybe, 'Step 1: look'), ['done', 'stay'], 'without a branch that fits, it is over');
  const after = team([['look'], ['stay'], ['end']], [{ step: 'look' }, { ...IF, else: [] } as FlowNode, { step: 'end' }]);
  assert.deepEqual(await states(after, 'Step 1: look'), ['waiting', '']);
  assert.deepEqual(await states(after, 'Step 1: look', 'Step 3: end'), ['done', 'stay']);
  const none = team([['plan'], ['build']], [{ step: 'plan' }, each('task', 'tasks', { step: 'build' })]);
  assert.deepEqual(await states(none, 'Step 1: plan'), ['done', 'build'], 'an empty list');
  const loop = team([['build'], ['test']], [{ id: 'u', kind: 'until', condition: 'x', max: 3, do: [{ step: 'build' }, { step: 'test' }] }]);
  assert.deepEqual(await states(loop, 'Step 1: b', 'Step 2: t', 'Step 1: b'), ['waiting', ''], 'in the middle of a round');
  assert.deepEqual(await states(loop, 'Step 1: b', 'Step 2: t', 'Step 1: b', 'Step 2: t'), ['done', '']);
});

test('the question of an approval in a branch is about that approval', (t) => {
  const f = follow(
    t,
    team([['look'], ['fix'], ['approve', []], ['ship']], [{ step: 'look' }, { id: 'b', kind: 'if', condition: 'x', do: [{ step: 'fix' }], else: [{ step: 'approve' }] }, { step: 'ship' }]),
  );
  f.agent('Step 1: look');
  f.tracker.asked();
  assert.deepEqual([f.run().at, f.run().state], [2, 'waiting']);
  f.tracker.answered();
  f.agent('Step 4: ship');
  assert.deepEqual([isSkipped(f.run(), 1), isSkipped(f.run(), 2)], [true, false]);
});

test('which item it is comes from the title, however an agent writes it', () => {
  const run = { steps: [{ id: 'a', title: 'a', agents: DEV }], flow: [each('task', '', each('test-file', '', { step: 'a' }))], at: 0 } as unknown as Run;
  const of = (title: string) =>
    itemsOf(title, run, 0)
      ?.map((i) => `${i.name} ${i.at}/${i.of}`)
      .join();
  assert.equal(of('Step 1 (task 4 of 10): build'), 'task 4/10');
  assert.equal(of('Step 1 (Task 4 of 10, test-file 2 of 3): build'), 'task 4/10,test-file 2/3');
  assert.equal(of('step_1_task_4_of_10_test_file_2_of_3_developer'), 'task 4/10,test-file 2/3', 'Codex allows only small letters');
  assert.equal(of('Step 1: build the task list'), undefined, 'a lead that forgets still has a run');
  assert.equal(itemsOf('Step 1 (task 4 of 10): x', { ...run, flow: undefined }, 0), undefined);
  assert.equal(withoutStep('Step 3 (task 4 of 10): build the login'), 'build the login');
  assert.equal(withoutStep('Step 3: build'), 'build');
  assert.equal(ranges([7, 1, 2, 3, 5]), '1 to 3, 5 and 7');
});

test('the page shows skipped steps, the item, and what became of each one', async (t) => {
  const f = follow(
    t,
    team(
      [['plan'], ['build'], ['review', ['reviewer']], ['ship'], ['fix']],
      [{ step: 'plan' }, each('task', 'tasks', { step: 'build' }, { step: 'review' }), { id: 'b', kind: 'if', condition: 'green', do: [{ step: 'ship' }], else: [{ step: 'fix' }] }],
    ),
  );
  f.agent('Step 1: plan');
  for (const n of [1, 2]) {
    f.agent(`Step 2 (task ${n} of 2): build part ${n}`);
    f.agent(`Step 3 (task ${n} of 2): review`, 'reviewer');
  }
  const { runModel } = await import('@antiphon/ui/hub/steps/model');
  const words = { lead: '', now: 'Now', agent: () => 'x', opens: () => false };
  const about = () => runModel(f.run(), words).steps.map((s) => s.node.about);
  const build = runModel(f.run(), words).steps[1].agents;
  assert.deepEqual([build.length, build[0].about], [1, 'task 2 of 2 · x'], 'the next item is not the same work again');
  f.agent('Step 5: fix');
  f.tracker.finishCard('All done');
  assert.deepEqual(about(), ['Done', 'Done', 'Done', 'Skipped', 'Done']);

  const page = await openHub('runs', {
    'accounts.signedIn': () => [],
    'agents.list': () => ({ agents: [], projectDir: '', userDir: '' }),
    'workflows.list': () => ({ workflows: [], projectDir: '', userDir: '' }),
    'workflows.teamSettings': () => [],
    'workflows.asking': () => ({ connected: {}, places: {} }),
    'workflows.ready': () => [],
    'workflows.teamTrack': () => true,
    'runs.list': () => [{ ...f.run(), thisProject: true }],
  });
  t.after(() => page.close());
  await page.settle(10);
  page.$(`[data-key="open.${f.run().id}"]`).click();
  await page.settle(10);
  assert.deepEqual(page.errors, []);
  const text = page.text('.page-runs');
  assert.match(text, /4\. shipSkipped/);
  assert.match(text, /2\. builddeveloper \(Claude\), started 2 times2 items/, 'not two rounds');
  assert.match(text, /Items of “For each task”TaskWhatResultAgents worked1build part 1Done/);
});
