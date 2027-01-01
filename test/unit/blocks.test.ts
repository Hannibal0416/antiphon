import assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { listReady, readReady } from '@antiphon/core/workflows/ready';
import type { Step, Workflow } from '@antiphon/shared/workflows/api';
import { cleanWorkflow } from '@antiphon/shared/workflows/edit';
import { blockData, elsesIn, freshIds, fromBlocks, memberData, NEW_BLOCKS, newBlocks, sameShape, stepData, toBlocks, type SavedBlock } from '@antiphon/ui/hub/workflows/blocks/model';

const READY = path.resolve('ready-made/workflows');
const step = (id: string, more: Partial<Step> = {}): Step => ({ id, kind: 'agents', title: id, instructions: '', members: [], ...more });
const member = (agent: string) => ({ agent, model: '', effort: '' as const, task: `What ${agent} does` });
const NESTED: Workflow = {
  name: 'nested',
  description: 'Everything at once',
  track: false,
  compactAt: 200_000,
  lead: { agent: 'nobody-has-this', instructions: 'Be brief', mcp: ['playwright', 'other'] },
  steps: [
    step('plan', { makes: 'tasks', members: [member('Plan')] }),
    step('build', {
      members: [
        { ...member('dev'), skills: ['tdd', 'crew:style'], mcp: ['playwright'] },
        { ...member('gone'), mcp: ['a', 'b'] },
      ],
      mcp: ['shared'],
      hooks: [
        { command: 'npm test', onFail: 'fix', maxRounds: 2 },
        { command: 'lint', onFail: 'note' },
      ],
    }),
    step('check', { members: [{ ...member('dev'), by: 'copilot', model: 'x' }], repeat: { step: 'build', maxRounds: 2 } }),
    step('ok', { kind: 'approval', repeat: { step: 'plan', maxRounds: 1 } }),
    step('ship', { members: [member('dev')] }),
  ],
  flow: [
    { step: 'plan' },
    { id: 'b1', kind: 'each', item: 'task', list: 'tasks', max: 20, do: [{ id: 'b2', kind: 'until', condition: 'good', max: 3, do: [{ step: 'build' }, { step: 'check' }] }] },
    { id: 'b3', kind: 'if', condition: 'green', do: [], else: [{ step: 'ok' }, { step: 'ship' }] },
  ],
};
/** Without what Blockly doesn't keep, such as what is undefined. */
const json = <T>(x: T): T => JSON.parse(JSON.stringify(x));

test('blocks: every workflow comes back as it was', () => {
  const ready = listReady(READY).map((r) => readReady(r.id, READY).workflow);
  assert.ok(ready.length > 3);
  for (const w of [...ready, NESTED, { ...NESTED, steps: [], flow: undefined }]) {
    const back = fromBlocks(json(toBlocks(w)), w);
    assert.deepEqual(json(cleanWorkflow(back.workflow)), json(cleanWorkflow(w)), w.name);
    assert.deepEqual(back.loose, []);
  }
});

test('blocks: a condition has a place for other steps only if it needs one, or was given one', () => {
  const plain: Workflow = { ...NESTED, flow: [{ id: 'b1', kind: 'if', condition: 'green', do: NESTED.steps.map((s) => ({ step: s.id })), else: [] }] };
  const typeIn = (state: ReturnType<typeof toBlocks>) => state.blocks!.blocks[0].next!.block!.type;
  assert.equal(typeIn(toBlocks(plain)), 'if');
  const open = toBlocks(plain, [], undefined, new Set(['b1']));
  assert.equal(typeIn(open), 'ifElse');
  assert.deepEqual([...elsesIn(open)], ['b1'], 'an empty one is found again');
  assert.deepEqual(json(fromBlocks(open, plain).workflow), json(fromBlocks(toBlocks(plain), plain).workflow), 'the workflow is the same');
  assert.deepEqual([...elsesIn(toBlocks(NESTED))], ['b3'], 'one with steps in it always has it');
  assert.deepEqual(
    newBlocks().map((b) => b.type),
    ['step', 'approval', 'if', 'ifElse', 'until', 'each'],
  );
});

test('blocks: what is not connected to the lead is no part of the workflow, and stays', () => {
  const loose: SavedBlock[] = [{ type: 'step', x: 300, y: 40, extraState: stepData(step('alone')) }];
  const state = toBlocks(NESTED, loose, { x: 7, y: 8 });
  const { workflow, loose: found, lead } = fromBlocks(state, NESTED);
  assert.deepEqual([workflow.steps.length, found, lead?.x, lead?.y], [5, loose, 7, 8]);
});

test('blocks: only a change of the arrangement needs new blocks', () => {
  assert.equal(sameShape(NESTED, { ...NESTED, steps: NESTED.steps.map((s) => ({ ...s, title: 'x' })) }), true);
  assert.equal(sameShape(NESTED, { ...NESTED, flow: undefined }), false);
  assert.equal(sameShape(NESTED, { ...NESTED, lead: { ...NESTED.lead, mcp: [] } }), false);
  assert.equal(sameShape(NESTED, { ...NESTED, steps: NESTED.steps.map((s) => ({ ...s, members: [] })) }), false);
});

test('blocks: agents and commands of a step can be in any order, and skills stay with their agent', () => {
  const w: Workflow = { ...NESTED, flow: undefined, steps: [NESTED.steps[1]] };
  const state = json(toBlocks(w));
  const box = state.blocks!.blocks[0].next!.block!.inputs!.MEMBERS;
  // The first command goes to the top.
  const [dev, gone, test] = [box.block!, box.block!.next!.block!, box.block!.next!.block!.next!.block!];
  const lint = test.next!.block!;
  box.block = { ...test, next: { block: { ...dev, next: { block: { ...gone, next: { block: lint } } } } } };
  assert.deepEqual(json(fromBlocks(state, w).workflow.steps), json(w.steps));
  assert.equal(sameShape(w, { ...w, steps: [{ ...w.steps[0], hooks: [] }] }), false);
  assert.equal(sameShape(w, { ...w, steps: [{ ...w.steps[0], members: [member('dev'), member('gone')] }] }), false);
});

test('blocks: new ones and copies get an id of their own', () => {
  const old = (data: Parameters<typeof freshIds>[0][number]['data']) => ({ data, isNew: false });
  const fresh = (data: Parameters<typeof freshIds>[0][number]['data']) => ({ data, isNew: true });
  const all = NESTED.steps.map((s) => old(stepData(s)));
  assert.deepEqual(freshIds(all), new Map());
  const first = freshIds([...all, fresh(NEW_BLOCKS.step), fresh(NEW_BLOCKS.approval), fresh(NEW_BLOCKS.if), fresh(memberData(member('dev')))]);
  assert.deepEqual(
    [...first].map(([i, d]) => [i, d.kind === 'step' ? d.step.id : d.kind === 'block' && d.block.id]),
    [
      [5, 's1'],
      [6, 's2'],
      [7, 'b1'],
    ],
  );
  // A loop that was copied with its steps: they go back to each other, and use their own list.
  const [plan, build, check] = NESTED.steps;
  const each = blockData(NESTED.flow![1] as Parameters<typeof blockData>[0]);
  const copy = [...freshIds([...all, old(each), ...[stepData(plan), each, stepData(build), stepData(check)].map(fresh)]).values()] as any[];
  assert.deepEqual([copy[0].step.id, copy[0].step.makes], ['s1', 'tasks-2']);
  assert.deepEqual([copy[1].block.id, copy[1].block.list], ['b2', 'tasks-2']);
  assert.deepEqual([copy[2].step.id, copy[3].step.id, copy[3].step.repeat.step], ['s2', 's3', 's2']);
  // Cut and pasted, or deleted and undone, it is still the same one.
  assert.deepEqual(freshIds([old(stepData(plan)), fresh(stepData(build))]), new Map());
});
