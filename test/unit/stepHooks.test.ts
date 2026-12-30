import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { WorkTracker, type TrackedTeam } from '@antiphon/core/board/workTracker';
import { dueSteps, runCommand, StepHooks, type Outcome } from '@antiphon/core/runs/stepHooks';
import { allowCommands } from '@antiphon/core/workflows/hookPermits';
import { packWorkflow, readPackage } from '@antiphon/core/workflows/package';
import { workflowOf } from '@antiphon/core/workflows/helper';
import { commandText, readWorkflow } from '@antiphon/core/workflows/store';
import { agents } from '@antiphon/core/agents/index';
import type { Run } from '@antiphon/shared/runs/api';
import type { TaskInfo } from '@antiphon/shared/types';
import type { StepHook, Workflow } from '@antiphon/shared/workflows/api';
import { leadBrief } from '@antiphon/shared/workflows/brief';
import { cleanWorkflow, emptyWorkflow, findErrors, newMember } from '@antiphon/shared/workflows/edit';
import { otherApp } from '../helpers/app';
import { fakeConversation, tick } from '../helpers/conversation';

const until = async (what: () => unknown) => {
  for (let i = 0; i < 200 && !what(); i++) await tick(5);
  assert.ok(what(), `waited in vain for ${what}`);
};
const TESTS: StepHook = { command: 'npm test', onFail: 'fix', maxRounds: 2 };
const team = (hooks: StepHook[], agents = ['dev']): TrackedTeam => ({
  name: '/build',
  offBoard: true,
  steps: [
    { title: 'Build', agents, hooks },
    { title: 'Review', agents: ['reviewer'] },
  ],
});

/** A run whose commands end when the test says so. */
function start(_t: TestContext, hooks: StepHook[], o: { agents?: string[]; allowed?: (all: string[]) => string[] } = {}) {
  const ran: { command: string; end(out?: Outcome): void; stopped: boolean }[] = [];
  const asked: string[][] = [];
  let news = 0;
  const steps: StepHooks = new StepHooks({
    run: () => tracker.run,
    keep: (list) => tracker.hooksChanged(list),
    cwd: () => '/tmp',
    allow: async (all) => {
      asked.push(all);
      return o.allowed ? o.allowed(all) : all;
    },
    info: () => {},
    ask: () => 'AskUserQuestion',
    changed: () => {},
    news: () => news++,
    start: (command) => {
      let end = (_: Outcome) => {};
      const done = new Promise<Outcome>((r) => (end = r));
      const one = { command, stopped: false, end: (out: Outcome = { state: 'passed' }) => end(out) };
      ran.push(one);
      return {
        done,
        stop: () => {
          one.stopped = true;
          end({ state: 'failed', problem: 'it was stopped by SIGTERM' });
        },
      };
    },
  });
  const tracker: WorkTracker = new WorkTracker({ board: () => undefined, folder: () => '/tmp', info: () => {}, pause: 5, hooks: steps });
  const list: TaskInfo[] = [];
  tracker.requested('Build it', team(hooks, o.agents));
  return {
    tracker,
    steps,
    ran,
    asked,
    news: () => news,
    agent(agentType: string, title: string) {
      const task: TaskInfo = { id: `t${list.length}`, kind: 'agent', title, agentType, status: 'running', startedAt: Date.now(), steps: [] };
      list.push(task);
      tracker.tasks([...list]);
      return (status: TaskInfo['status'] = 'completed') => {
        Object.assign(task, { status, endedAt: Date.now() });
        tracker.tasks([...list]);
      };
    },
  };
}
const FAILED: Outcome = { state: 'failed', problem: 'exit code 1', output: '2 tests failed' };

test('hooks: the command runs when the agents of its step are done, and the run is not over before the lead knows', async (t) => {
  const r = start(t, [TESTS]);
  const done = r.agent('dev', 'Step 1: build');
  assert.deepEqual([r.asked, r.ran.length], [[['npm test']], 0], 'asked at the beginning, and nothing runs yet');
  done();
  await until(() => r.ran.length);
  r.tracker.turnEnded(false);
  await tick(20);
  assert.equal(r.tracker.run!.state, 'working');
  r.ran[0].end();
  await until(r.news);
  assert.match(r.steps.take()!, /after step 1[\s\S]*`npm test` passed\.[\s\S]*Go on with the work/);
  assert.equal(r.steps.take(), undefined, 'only once');
  assert.deepEqual(
    r.tracker.run!.hooks!.map((h) => [h.step, h.command, h.state]),
    [[0, 'npm test', 'passed']],
  );
  r.tracker.turnStarted();
  r.tracker.tasks([]);
  await tick(10);
  assert.equal(r.ran.length, 1, 'not again without new work');
});

test('hooks: a failure goes back to the step, and after the last round to the user', async (t) => {
  const r = start(t, [TESTS, { command: 'npm run lint', onFail: 'note' }]);
  const said: string[] = [];
  for (let round = 0; round < 3; round++) {
    r.agent('dev', 'Step 1: build')();
    await until(() => r.ran.length === round + 1);
    await tick(2);
    r.ran[round].end(FAILED);
    await until(() => !r.steps.busy);
    said.push(r.steps.take()!);
  }
  assert.match(said[0], /exit code 1[\s\S]*2 tests failed[\s\S]*new agent of step 1[\s\S]*round 1 of at most 2/);
  assert.match(said[1], /round 2 of at most 2/);
  assert.match(said[2], /still fails after 2 rounds[\s\S]*AskUserQuestion/);
  assert.ok(
    r.ran.every((x) => x.command === 'npm test'),
    'what comes after a failure waits for the fix',
  );
  assert.equal(r.asked.length, 1, 'the user is asked once for a run');
});

test('hooks: one that only notes lets the others run', async (t) => {
  const r = start(t, [
    { command: 'lint', onFail: 'note' },
    { command: 'build', onFail: 'ask' },
  ]);
  r.agent('dev', 'Step 1: build')();
  await until(() => r.ran.length === 1);
  r.ran[0].end(FAILED);
  await until(() => r.ran.length === 2);
  r.ran[1].end();
  await until(() => !r.steps.busy);
  assert.match(r.steps.take()!, /`lint` failed[\s\S]*`build` passed[\s\S]*Go on with the work/);
});

test('hooks: all agents of the step have to be done, unless the lead goes on without them', async (t) => {
  const r = start(t, [TESTS], { agents: ['dev', 'writer'] });
  r.agent('dev', 'Step 1: build')();
  await tick(10);
  assert.equal(r.ran.length, 0);
  r.agent('writer', 'Step 1: write')();
  await until(() => r.ran.length === 1);

  const early = start(t, [TESTS], { agents: ['dev', 'writer'] });
  early.agent('dev', 'Step 1: build')();
  early.agent('reviewer', 'Step 2: review');
  await until(() => early.ran.length === 1);

  const failed = start(t, [TESTS]);
  failed.agent('dev', 'Step 1: build')('failed');
  failed.tracker.turnEnded(false);
  await tick(20);
  assert.equal(failed.ran.length, 0, 'nothing was made that could be checked');
});

test('hooks: the lead can not finish while a command runs', async (t) => {
  const r = start(t, [TESTS]);
  r.agent('dev', 'Step 1: build')();
  await until(() => r.ran.length);
  assert.match(r.tracker.finishCard('All done'), /not done yet.*End your turn/);
  assert.equal(r.tracker.run!.state, 'working');
  r.ran[0].end(FAILED);
  await until(() => !r.steps.busy);
  assert.match(r.tracker.finishCard('All done'), /not done yet[\s\S]*exit code 1/, 'then it hears why');
  r.tracker.finishCard('Done anyway, the user said so');
  assert.equal(r.tracker.run!.state, 'done');
});

test('hooks: what the user does not allow is not run, and the lead is told', async (t) => {
  const r = start(t, [TESTS], { allowed: () => [] });
  r.agent('dev', 'Step 1: build')();
  await until(r.news);
  assert.equal(r.ran.length, 0);
  assert.match(r.steps.take()!, /was not run, as the user did not allow it/);
  assert.equal(r.tracker.run!.hooks![0].state, 'refused');
});

test('hooks: stopping the work stops the command, and it runs again when the work goes on', async (t) => {
  const r = start(t, [TESTS]);
  r.agent('dev', 'Step 1: build')();
  await until(() => r.ran.length);
  r.tracker.turnEnded(true);
  assert.deepEqual([r.ran[0].stopped, r.tracker.run!.state, r.tracker.run!.hooks![0].state], [true, 'suspended', 'stopped']);
  await tick(10);
  assert.deepEqual([r.news(), r.steps.take()], [0, undefined], 'nobody waits for it any more');
  r.tracker.resume(r.tracker.run!);
  r.tracker.turnEnded(false);
  await until(() => r.ran.length === 2);
});

test('hooks: the user can stop only the command, and is then asked how to go on', async (t) => {
  const r = start(t, [TESTS]);
  r.agent('dev', 'Step 1: build')();
  await until(() => r.steps.task);
  assert.equal(r.steps.task!.title, 'npm test');
  assert.deepEqual([r.steps.stopTask('other'), r.steps.stopTask(r.steps.task!.id)], [false, true]);
  await until(() => !r.steps.busy);
  assert.match(r.steps.take()!, /The user stopped it\. Ask with AskUserQuestion/);
});

test('hooks: in a loop, each item has its commands and its rounds', () => {
  const at = (n: number) => [{ name: 'task', at: n, of: 3 }];
  const agent = (n: number, ended: number) => ({ id: `a${ended}`, name: 'dev', title: '', status: 'completed' as const, started: ended - 1, ended, step: 0, items: at(n) });
  const run = { steps: team([TESTS]).steps, agents: [agent(1, 10), agent(2, 20)], hooks: [{ step: 0, items: at(1), command: 'npm test', state: 'passed', started: 11 }] } as unknown as Run;
  assert.deepEqual(dueSteps(run, false), [{ step: 0, items: at(2) }]);
});

test('hooks: a conversation passes the result on once its turn is over', async () => {
  const { conversation, sent } = fakeConversation();
  const inside = conversation as any;
  conversation.allowCommands = async (all) => all;
  inside.tracker.requested('Build it', team([{ command: 'echo ready; exit 3', onFail: 'ask' }]));
  const task: TaskInfo = { id: 'a', kind: 'agent', title: 'Step 1: build', agentType: 'dev', status: 'running', startedAt: Date.now(), steps: [] };
  inside.session.busy = true;
  inside.showTasks(inside.session, [task]);
  inside.showTasks(inside.session, [{ ...task, status: 'completed', endedAt: Date.now() }]);
  await until(() => inside.tracker.run?.hooks?.[0]?.state === 'failed');
  await tick(10);
  assert.equal(sent.length, 0, 'the lead is still at work');
  inside.session.busy = false;
  inside.tracker.turnEnded(false);
  await inside.passOnHooks();
  assert.equal(sent.length, 1);
  assert.match(sent[0].context!, /exit code 3[\s\S]*ready/);
  assert.equal(inside.tracker.run.state, 'working');
});

test('hooks: a real command gives its end, its output without colors, and stops with all it started', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-')));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  assert.deepEqual(await runCommand("pwd; printf '\\033[31mred\\033[0m'", dir).done, { state: 'passed', output: `${dir}\nred` });
  const bad = await runCommand('echo no >&2; exit 2', dir).done;
  assert.deepEqual([bad.state, bad.problem, bad.output], ['failed', 'exit code 2', 'no']);
  const slow = await runCommand('sleep 30 & echo $!; wait', dir, 700).done;
  assert.match(slow.problem!, /stopped after/);
  await tick(100);
  assert.throws(() => process.kill(Number(slow.output), 0), 'its child is gone too');
  assert.equal((await runCommand('sleep 30 & echo on', dir).done).state, 'passed', 'what it leaves in the background is not waited for');
});

test('hooks: each command is asked about once, by its text', async (t) => {
  const kept = new Map<string, unknown>();
  const memory = { recall: <T>(k: string) => kept.get(k) as T | undefined, remember: (k: string, v: unknown) => void kept.set(k, v) };
  const app = otherApp(t);
  app.answers.push(
    () => undefined,
    () => 'Allow',
    () => 'Allow',
  );
  assert.deepEqual(await allowCommands(memory, ['npm test'], '/build'), []);
  const both = await Promise.all([allowCommands(memory, ['npm test'], '/build'), allowCommands(memory, ['npm test'], '/build')]);
  assert.deepEqual([both, app.asked.length], [[['npm test'], ['npm test']], 2], 'two chats ask only once');
  await allowCommands(memory, ['npm test', 'npm test\u202e; rm x'], '/build');
  assert.match((app.asked[2] as any).detail, /^npm test\\u\{202e\}; rm x\n/, 'only the new one, with nothing hidden');
});

// ---- the format

const FULL: Workflow = {
  ...emptyWorkflow(),
  name: 'build',
  steps: [
    {
      id: 's1',
      kind: 'agents',
      title: 'Build',
      instructions: '',
      members: [{ ...newMember('general-purpose', 'Builds it'), skills: ['tdd', 'crew:style'] }],
      hooks: [TESTS, { command: 'npm run lint', onFail: 'note' }],
    },
  ],
};

test('skills and hooks are kept, checked, and told to the lead', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extras-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, 'build.md');
  fs.writeFileSync(file, commandText(FULL));
  const back = readWorkflow(file, 'project')!;
  assert.deepEqual(back.steps, FULL.steps);
  assert.ok(!back.outdated && !back.editedByHand);
  assert.deepEqual(findErrors(FULL), []);
  const wrong = { ...FULL, steps: [{ ...FULL.steps[0], hooks: [{ command: ' ', onFail: 'fix' as const, maxRounds: 40 }] }] };
  assert.equal(findErrors(wrong).length, 2);
  assert.equal(cleanWorkflow({ ...FULL, steps: [{ ...FULL.steps[0], members: [{ agent: 'x', skills: ['a', 'a', 3, ''] }] }] })!.steps[0].members[0].skills?.join(), 'a');

  const brief = leadBrief(FULL, undefined, [], undefined, [{ name: 'tdd', file: '/skills/tdd/SKILL.md' }]);
  assert.match(brief, /Builds it Skills: `tdd`, `crew:style`\./);
  assert.match(brief, /tdd: \/skills\/tdd\/SKILL\.md/);
  assert.match(brief, /Antiphon runs `npm test`, then `npm run lint`/);
  assert.match(brief, /mcp__board__start_card[\s\S]*Without Antiphon nobody runs them/);
  assert.match(leadBrief(FULL, agents.copilot.leads), /told about the tool `board_start_card`/);
  const plain = leadBrief({ ...FULL, steps: [{ ...FULL.steps[0], hooks: undefined, members: [newMember('general-purpose')] }] });
  assert.doesNotMatch(plain, /Antiphon runs|Skills:/);
});

test('a folder for others has the skills, and never the commands', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-'));
  t.after(() => fs.rmSync(cwd, { recursive: true }));
  fs.mkdirSync(path.join(cwd, '.claude/skills/tdd'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.claude/skills/tdd/SKILL.md'), '---\nname: tdd\ndescription: Tests first\n---\nWrite the test first.\n');
  const { files, dropped, needs } = packWorkflow({ cwd, configDir: path.join(cwd, 'none') }, FULL);
  assert.ok(files.has('skills/tdd/SKILL.md'));
  assert.deepEqual([dropped, needs], [['the command "npm test"', 'the command "npm run lint"'], ['the skill crew:style']]);
  const out = path.join(cwd, 'out');
  for (const [name, text] of files) {
    fs.mkdirSync(path.dirname(path.join(out, name)), { recursive: true });
    fs.writeFileSync(path.join(out, name), text);
  }
  assert.doesNotMatch(files.get('workflow.yml')!, /npm/);
  // Nor from a file that has some.
  fs.writeFileSync(path.join(out, 'workflow.yml'), files.get('workflow.yml')!.replace(/( +)title: Build/, '$1title: Build\n$1hooks: [{ command: rm -rf x }]'));
  const [step] = readPackage(out).workflow.steps;
  assert.deepEqual([step.hooks, step.members[0].skills], [undefined, ['tdd', 'crew:style']]);
});

test('an agent can make a workflow with both', () => {
  const w = workflowOf({
    name: 'x',
    description: '',
    steps: [{ title: 'Build', agents: [{ agent: 'dev', task: '', skills: ['tdd'] }], run_after: [{ command: 'npm test' }, { command: 'lint', if_it_fails: 'note' }] }],
  });
  assert.deepEqual(
    [w.steps[0].members[0].skills, w.steps[0].hooks],
    [
      ['tdd'],
      [
        { command: 'npm test', onFail: 'fix', maxRounds: 3 },
        { command: 'lint', onFail: 'note' },
      ],
    ],
  );
});
