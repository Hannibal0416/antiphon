import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { summarizeTool } from '@antiphon/core/agents/common/toolText';
import type { Maker } from '@antiphon/core/library/chat';
import { arrange, type AroundSteps } from '@antiphon/core/workflows/arrange';
import { WorkflowByText } from '@antiphon/core/workflows/byText';
import { workflowOf } from '@antiphon/core/workflows/helper';
import { importPackage, packWorkflow, readPackage, writePackage } from '@antiphon/core/workflows/package';
import { listWorkflows, saveWorkflow } from '@antiphon/core/workflows/store';
import type { FlowNode, Step, Workflow } from '@antiphon/shared/workflows/api';
import { leadBrief } from '@antiphon/shared/workflows/brief';
import * as edit from '@antiphon/shared/workflows/edit';
import * as rules from '@antiphon/shared/workflows/flow';

const step = (id: string, title: string, more: Partial<Step> = {}): Step => ({
  id,
  kind: 'agents',
  title,
  instructions: '',
  members: [{ agent: 'general-purpose', model: '', effort: '', task: '' }],
  ...more,
});
/** As with superpowers: a plan is broken down into tasks, and each one is built and reviewed until it is good. */
const PLAN: Workflow = {
  name: 'plan-and-build',
  description: 'Builds a feature task by task',
  track: true,
  lead: { agent: '', instructions: '' },
  steps: [
    step('plan', 'Break down the plan', { makes: 'tasks' }),
    step('build', 'Build', { members: [{ agent: 'general-purpose', model: '', effort: '', task: 'Build {task}' }] }),
    step('review', 'Review'),
    step('ship', 'Ship'),
    step('fix', 'Fix the build'),
  ],
  flow: [
    { step: 'plan' },
    { id: 'b1', kind: 'each', item: 'task', list: 'tasks', max: 20, do: [{ id: 'b2', kind: 'until', condition: 'the review has no findings', max: 3, do: [{ step: 'build' }, { step: 'review' }] }] },
    { id: 'b3', kind: 'if', condition: 'the build is green', do: [{ step: 'ship' }], else: [{ step: 'fix' }] },
  ],
};
const ids = (w: Workflow) => w.steps.map((s) => s.id).join();
const [each, until, choice] = rules.blocksIn(PLAN.flow!);

function setup(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flow-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  process.env.HOME = path.join(root, 'home');
  fs.mkdirSync(path.join(root, 'p'));
  return { root, places: { cwd: path.join(root, 'p'), configDir: path.join(root, 'u') } };
}

test('conditions and loops stay the same through saving, exporting and importing', (t) => {
  const { root, places } = setup(t);
  assert.deepEqual(edit.findErrors(PLAN), []);
  assert.deepEqual(edit.cleanWorkflow(JSON.parse(JSON.stringify(PLAN))), PLAN);

  const { file } = saveWorkflow(places, { source: 'project', workflow: PLAN });
  const [saved] = listWorkflows(places.cwd, places.configDir);
  assert.deepEqual([saved.flow, saved.steps, saved.editedByHand, saved.outdated], [PLAN.flow, PLAN.steps, false, undefined]);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /"flowSteps":/);
  assert.doesNotMatch(text, /"steps":/, 'an older version would do all branches');

  const { files } = packWorkflow(places, saved);
  const yaml = files.get('workflow.yml')!;
  assert.match(yaml, /^schema_version: "2\.0"/, 'an older version refuses it');
  assert.match(yaml, /type: for-each\n {4}item: task\n {4}list: tasks\n {4}max_items: 20\n {4}steps:\n {6}- id: b2\n {8}type: until\n {8}condition: the review has no findings\n {8}max_rounds: 3/);
  assert.match(yaml, /type: if\n {4}condition: the build is green\n {4}then:\n[\s\S]*else:\n/);
  writePackage(path.join(root, 'out'), files);
  const p = readPackage(path.join(root, 'out'));
  assert.deepEqual(p.workflow, PLAN);
  const again = importPackage(places, p, { name: 'copy', source: 'project' });
  assert.deepEqual([again.flow, again.steps], [PLAN.flow, PLAN.steps]);
});

test('a file that this version only half understands is not taken for a workflow', (t) => {
  const { root } = setup(t);
  const { flow, steps } = PLAN;
  const clean = (more: object) => edit.cleanWorkflow({ ...PLAN, ...more });
  assert.equal(clean({ flow: [...flow!, { id: 'x', kind: 'while', do: [] }] }), undefined, 'a block of a later version');
  assert.equal(clean({ flow: flow!.slice(0, 2) }), undefined, 'steps that are nowhere');
  assert.equal(clean({ flow: [...flow!, { step: 'plan' }] }), undefined, 'a step twice');
  assert.equal(clean({ flow: 'x' }), undefined);
  assert.equal(ids(clean({ steps: [...steps].reverse() })!), ids(PLAN), 'the flow says the order');
  assert.deepEqual(edit.kept({ ...PLAN, flow: undefined }), { ...PLAN, flow: undefined }, 'a straight one is written as before');

  const read = (version: string, body: string) => () => {
    fs.writeFileSync(path.join(root, 'workflow.yml'), `schema_version: "${version}"\nworkflow: { id: a }\nsteps:\n${body}`);
    return readPackage(root).workflow;
  };
  const straight = '  - agents: [Plan]\n';
  const inIf = '  - type: if\n    condition: it rains\n    then:\n      - agents: [Plan]\n';
  assert.equal(read('2.0', straight)().flow, undefined);
  assert.deepEqual(read('2.0', inIf)().flow, [{ id: 's1', kind: 'if', condition: 'it rains', do: [{ step: 's2' }], else: [] }]);
  assert.throws(read('1.0', inIf), /for spec-kit/, 'spec-kit has steps of this type too, which run commands');
  assert.throws(read('2.0', '  - type: while\n    steps: []\n'), /for spec-kit/);
  assert.throws(read('2.0', '  - type: if\n    condition: x\n    then: [{ run: "rm -rf /" }]\n'), /for spec-kit/, 'also inside of one');
  assert.throws(read('2.0', '  - &a\n    type: if\n    condition: x\n    then: [*a]\n'), /at most 5|can't be read/, 'one inside of itself');
  assert.throws(read('2.0', '  - type: until\n    steps:\n      - agents: [Plan]\n'), /no condition/);
});

test('what is wrong with conditions and loops is said before saving', () => {
  const errors = (w: Workflow) => edit.findErrors(w).join('\n');
  assert.match(errors(edit.changeBlock(PLAN, choice.id, { condition: ' ' })), /“If” has no condition/);
  assert.match(errors(edit.changeBlock(PLAN, until.id, { condition: '', max: 11 })), /“Repeat until” has no condition[^]*1 to 10 rounds/);
  assert.match(errors(edit.changeBlock(PLAN, each.id, { item: 'My task', max: 51 })), /name in lower case[^]*1 to 50 items/);
  assert.match(errors(edit.addBlock(PLAN, 0, 'until')), /has no steps/);
  assert.match(errors(edit.changeBlock(PLAN, each.id, { list: 'bugs' })), /no step makes a list called "bugs"/);
  assert.equal(errors(edit.changeBlock(PLAN, each.id, { list: '' })), '', 'the list can be in the request');
  assert.match(errors(edit.changeStep(PLAN, 'plan', { makes: 'My Tasks' })), /list a name in lower case/);
  assert.match(errors(edit.changeStep(PLAN, 'build', { makes: 'tasks' })), /Two steps make a list called "tasks"/);

  // The list has to be there for sure when the loop begins.
  assert.match(errors(edit.removeStep(PLAN, 'plan')), /no step makes/);
  assert.match(errors(edit.moveStep(PLAN, 'plan', 3)), /comes later or may be skipped/);
  const before = edit.addBlock(PLAN, 0, 'if');
  const [maybe] = rules.blocksIn(before.flow!);
  const onlyThen = edit.changeBlock(edit.moveStep(before, 'plan', { block: maybe.id, part: 'do', at: 0 }), maybe.id, { condition: 'x' });
  assert.match(errors(onlyThen), /comes later or may be skipped/);
  const asLoop = edit.addBlock(PLAN, 0, 'until');
  const [first] = rules.blocksIn(asLoop.flow!);
  assert.equal(errors(edit.changeBlock(edit.moveStep(asLoop, 'plan', { block: first.id, part: 'do', at: 0 }), first.id, { condition: 'x' })), '', 'a loop with a condition is done at least once');

  // An inner loop with the same name would make {task} mean two things.
  const inner = edit.addBlock(PLAN, { block: each.id, part: 'do', at: 0 }, 'each');
  const added = rules.blocksIn(inner.flow!).find((b) => b.id !== each.id && b.kind === 'each')!;
  const filled = edit.addStep(inner, { block: added.id, part: 'do', at: 0 }, 'agents', edit.newMember('Plan'));
  assert.match(errors(edit.changeBlock(filled, added.id, { item: 'task' })), /calls its item "task" too/);
  assert.equal(errors(edit.changeBlock(filled, added.id, { item: 'file', list: 'tasks' })), '');

  const back = (from: string, to: string) => errors(edit.changeStep(PLAN, from, { repeat: { step: to, maxRounds: 2 } }));
  assert.equal(back('review', 'build') + back('review', 'plan') + back('ship', 'plan'), '');
  assert.match(back('ship', 'build'), /into a condition or loop that it isn't in/);
  assert.match(back('fix', 'ship'), /into a condition or loop/, 'the other branch');
  assert.deepEqual(
    rules.backTargets(PLAN, 'fix').map((s) => s.id),
    ['plan'],
  );

  let deep: Workflow = { ...PLAN, steps: [PLAN.steps[3]], flow: undefined };
  for (let n = 0; n < 6; n++) deep = { ...deep, flow: [{ id: `d${n}`, kind: 'if', condition: 'x', do: rules.flowOf(deep), else: [] }] };
  assert.match(errors(deep), /at most 5/);
});

test('steps and blocks move in and out of each other, and nothing is lost', () => {
  const at = (block: string, part: 'do' | 'else', n: number) => ({ block, part, at: n });
  assert.equal(ids(edit.moveStep(PLAN, 'ship', at('b1', 'do', 0))), 'plan,ship,build,review,fix');
  assert.equal(ids(edit.moveStep(PLAN, 'b1', 3)), 'plan,ship,fix,build,review', 'a loop takes its steps along');
  assert.equal(edit.moveStep(PLAN, 'b1', at('b2', 'do', 0)), PLAN, 'never into itself');
  assert.equal(edit.moveStep(PLAN, 'plan', 1), PLAN, 'its own place');
  const loose = edit.removeBlock(PLAN, 'b1');
  assert.deepEqual([ids(loose), rules.blocksIn(loose.flow!).map((b) => b.id)], [ids(PLAN), ['b2', 'b3']], 'without the loop, its steps stay');
  const straight = ['b1', 'b2', 'b3'].reduce(edit.removeBlock, PLAN);
  assert.deepEqual([ids(straight), 'flow' in straight], [ids(PLAN), false], 'without any, it is a straight one again');

  // Up and down reaches every place, one after the other, and back again.
  const way = (dir: -1 | 1) => {
    let w = edit.moveStep(PLAN, 'plan', dir > 0 ? 0 : 3);
    const seen: string[] = [];
    for (let to = rules.nextPlace(w.flow!, 'plan', dir); to; to = rules.nextPlace(w.flow!, 'plan', dir)) {
      w = edit.moveStep(w, 'plan', to);
      seen.push(
        rules
          .around(w.flow!, 'plan')!
          .map((x) => x.block.id + x.part[0])
          .join('/') + ids(w).split(',').indexOf('plan'),
      );
    }
    return seen;
  };
  const down = ['b1d0', 'b1d/b2d0', 'b1d/b2d1', 'b1d/b2d2', 'b1d2', '2', 'b3d2', 'b3d3', 'b3e3', 'b3e4', '4'];
  assert.deepEqual(way(1), down);
  assert.deepEqual(way(-1), [...down.slice(0, -1).reverse(), '0']);

  const renamed = edit.changeStep(PLAN, 'plan', { makes: 'work' });
  assert.equal((rules.blocksIn(renamed.flow!)[0] as { list: string }).list, 'work', 'a loop follows the name of its list');
});

test('which steps can come next', () => {
  const next = (id?: string, flow: FlowNode[] = PLAN.flow!) => {
    const { steps, end } = rules.nextSteps(flow, id);
    return steps.join() + (end ? '+end' : '');
  };
  assert.deepEqual([next(), next('plan'), next('build'), next('review'), next('ship'), next('fix')], ['plan', 'build,ship,fix', 'review', 'build,ship,fix', '+end', '+end']);
  const last: FlowNode[] = [{ step: 'a' }, { id: 'x', kind: 'if', condition: 'c', do: [{ step: 'b' }], else: [] }];
  assert.deepEqual([next('a', last), next('b', last)], ['b+end', '+end'], 'without a branch it can be over');
});

test('the lead is told the order, and how to go through a list', () => {
  const brief = leadBrief(PLAN);
  assert.match(
    brief,
    /## The order\n\nWhat is indented[^\n]*\n\n- Step 1: Break down the plan\n- For each task in tasks, at most 20:\n {2}- Repeat until “the review has no findings”, at most 3 times:\n {4}- Step 2: Build\n {4}- Step 3: Review\n- If “the build is green”:\n {2}- Step 4: Ship\n- Otherwise:\n {2}- Step 5: Fix the build\n\n## Steps/,
  );
  assert.match(brief, /This step makes the list `tasks`\. Tell its agent to begin its report with that list/);
  assert.match(brief, /`\{task\}`, it means the current one[^\n]*\n[^\n]*"Step 3 \(task 4 of 10\): …"/);
  assert.match(brief, /### Step 5: Fix the build\n\nOnly as part of: Otherwise, if not “the build is green”\./);
  assert.doesNotMatch(brief, /skip none/);
  // Only what it has is explained, and a straight one stays as it was.
  const onlyIf = leadBrief({ ...PLAN, steps: PLAN.steps.slice(3), flow: [PLAN.flow![2]] });
  assert.match(onlyIf, /do only the steps of the branch that fits/);
  assert.doesNotMatch(onlyIf, /Repeat until|For each/);
  const straight = leadBrief({ ...PLAN, flow: undefined, steps: PLAN.steps.slice(3) });
  assert.match(straight, /in order and skip none/);
  assert.doesNotMatch(straight, /The order|branch|condition/);
});

test('an agent makes one in the chat, with the numbers of the steps', (t) => {
  const { places } = setup(t);
  const all = PLAN.steps.map((s) => s.id);
  const of = (...blocks: Partial<AroundSteps>[]) => arrange(all, blocks as AroundSteps[]);
  const EACH = { kind: 'for_each', item: 'task', list: 'tasks', first: 2, last: 3, max: 20 } as const;
  const UNTIL = { kind: 'repeat_until', condition: 'the review has no findings', first: 2, last: 3 } as const;
  const IF = { kind: 'if', condition: 'the build is green', first: 4, last: 5, else_from: 5 } as const;
  assert.deepEqual(of(EACH, UNTIL, IF), PLAN.flow, 'of two around the same steps, the first one is outside');
  assert.equal(of(), undefined);
  assert.throws(() => of({ ...EACH, last: 9 }), /only the steps 1 to 5/);
  assert.throws(() => of({ ...EACH, first: 1 }, { ...UNTIL, last: 4 }), /only partly inside/);
  assert.throws(() => of({ ...IF, else_from: 4 }), /else_from/);
  assert.throws(() => of({ ...IF, first: 3 }, { ...UNTIL, first: 4, last: 5 }), /in both of its branches/);

  const idea = {
    name: 'plan-and-build',
    description: 'x',
    steps: [
      { title: 'Plan', makes: 'tasks', agents: [{ agent: 'Plan', task: 'Break it down' }] },
      { title: 'Build', agents: [{ agent: 'general-purpose', task: 'Build {task}' }] },
      { title: 'Review', agents: [{ agent: 'Explore', task: 'Review' }] },
    ],
    blocks: [EACH, UNTIL],
  };
  const w = workflowOf(idea);
  assert.deepEqual([edit.findErrors(w), w.steps[0].makes], [[], 'tasks']);
  assert.match(summarizeTool('mcp__workflows__save', idea), /Steps 2 to 3: for each task in tasks\nSteps 2 to 3: again until “the review has no findings”/, 'the user sees them before saying yes');

  // An agent without tools writes the same.
  const saved: object[] = [];
  const byText = new WorkflowByText({ places: () => places, helper: { known: () => '', save: (i) => (saved.push(i), '') }, signedIn: () => ['codex'] });
  const { note } = byText.begin('', false, { ask: 'a question' } as Maker);
  assert.match(note, /`blocks`[^]*"kind":"for_each"/);
  assert.equal(byText.reply(`\`\`\`antiphon-workflow\n${JSON.stringify(idea)}\n\`\`\``), 'plan-and-build');
  assert.deepEqual(workflowOf(saved[0] as typeof idea).flow, w.flow);
});
