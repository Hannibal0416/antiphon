import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ListedRun } from '@antiphon/shared/runs/api';
import { carryOut, readOrders } from '@antiphon/core/runs/manage';
import { statusOf } from '@antiphon/shared/runs/status';

const at = (h: number, m = 0) => new Date(2026, 11, 24, h, m).getTime();
const run = (more: Partial<ListedRun>): ListedRun => ({
  id: 'r',
  workflow: '/fix-bug',
  title: 'Total is wrong',
  request: 'The total\nis wrong',
  state: 'working',
  agent: 'claude',
  folder: '/p',
  thisProject: true,
  at: 1,
  steps: [
    { title: 'Find the cause', agents: ['investigator'] },
    { title: 'You approve the fix', agents: [] },
  ],
  agents: [],
  started: at(9),
  updated: at(10),
  ...more,
});

test('an assistant is told how each run is', () => {
  const text = statusOf(
    [
      run({
        state: 'waiting',
        background: 'copy',
        auto: true,
        talk: { said: '', now: [], ask: { id: 1, kind: 'question', number: 1, total: 1, question: 'Fix it like this?', header: '', options: [], multiSelect: false } },
        agents: [{ id: 'a', name: 'investigator', title: 'Look at totals', status: 'completed', started: 1, report: 'A long report' }],
      }),
      run({
        workflow: '/spec-driven',
        title: 'Export',
        state: 'done',
        ended: at(11, 30),
        summary: 'Export works.',
        report: {
          checks: [
            { name: 'Lint', result: 'failed' },
            { name: 'Unit tests', result: 'passed' },
          ],
          look: [{ title: 'Old files', why: 'x', severity: 'high' }],
        },
        files: [{ path: 'a.ts', made: true }],
        since: { files: { secret: '1' } },
      }),
      run({ title: 'Stopped', state: 'failed', problem: 'limit reached', at: -1 }),
      run({ title: 'Of another project', thisProject: false }),
    ],
    at(12, 5),
  );
  assert.match(text, /^It is 2026-12-24 12:05\. Runs in this project: 1 not finished, 2 ended\./);
  assert.match(
    text,
    /### \/fix-bug: Total is wrong\n- State: waiting for the user\n- Started 2026-12-24 09:00 by a connector; last change 2 h 5 min ago\n- Led by Claude, in the background\n- Asked for: The total is wrong\n- At step 2 of 2: You approve the fix/,
  );
  assert.match(text, /1\. Find the cause \(investigator\); 2\. You approve the fix \(the user approves\)\n- It asks the user: Fix it like this\?\n- Agents: investigator, finished: Look at totals/);
  assert.match(
    text,
    /Ended last.*Export\n- State: completed\n.*ended 2026-12-24 11:30, after 2 h 30 min.*Result: Export works\.\n- Checks that failed: Lint\n- To look at first: Old files\n- Changed files: 1/s,
  );
  assert.match(text, /Stopped\n- State: failed.*At none of its 2 steps yet.*Problem: limit reached/s);
  assert.doesNotMatch(text, /another project|secret|long report/);
});

test('many runs stay short, the newest first', () => {
  const many = (state: ListedRun['state'], n: number) =>
    Array.from({ length: n }, (_, i) => run({ title: `${state} ${i}`, state, updated: at(0) + i * 60_000, request: 'x'.repeat(5000), summary: 'y'.repeat(5000), problem: 'z'.repeat(5000) }));
  const text = statusOf([...many('suspended', 25), ...many('done', 60)], at(12));
  assert.ok(text.length < 50_000, String(text.length));
  assert.match(text, /\(5 more are not listed here\)/);
  assert.match(text, /## Ended last\n\n### \/fix-bug: done 59\n/);
  assert.match(text, /## Ended before\n\n- \/fix-bug, "done 49": completed, 2026-12-24 00:49\n/);
  assert.match(text, /\(20 more are not listed here\)$/);
  assert.equal(statusOf([], at(12)), 'It is 2026-12-24 12:00. Runs in this project: 0 not finished, 0 ended.');
});

test('an assistant that manages runs gets their ids, and only plain orders count', () => {
  const id = '1a2b3c4d-0000-4000-8000-000000000000';
  assert.match(statusOf([run({ id })], at(12), true), /- Id: 1a2b3c4d\n- State: working/);
  assert.doesNotMatch(statusOf([run({ id })], at(12)), /1a2b3c4d/);
  assert.deepEqual(readOrders(['resume 1a2b3c4d', 'Abort `5e6f7a8b`', 'suspend 1a2b3c4d', 'resume <id>', 'delete 1a2b3c4d', 'please resume 1a2b3c4d']), [
    { do: 'resume', run: '1a2b3c4d' },
    { do: 'abort', run: '5e6f7a8b' },
  ]);
});

test('what it orders is checked against how the runs are by then, and says what came of it', async () => {
  const did: string[] = [];
  const runs = [
    run({ id: 'aaaaaaaa-1', title: 'Failed', state: 'failed', background: 'copy' }),
    run({ id: 'bbbbbbbb-1', title: 'Busy', background: 'copy' }),
    run({ id: 'cccccccc-1', title: 'Finished', state: 'done', background: 'copy' }),
    run({ id: 'dddddddd-1', title: 'Chat', state: 'suspended' }),
    run({ id: 'eeeeeeee-1', title: 'Other', state: 'failed', thisProject: false }),
    run({ id: 'ffffffff-1', title: 'Gone', state: 'failed', background: 'copy' }),
  ];
  const host = {
    list: () => runs,
    resume: (id: string) => {
      if (id.startsWith('f')) throw new Error('the folder no longer exists');
      did.push(`resume ${id}`);
    },
    end: async (id: string, how: string) => void did.push(`${how} ${id}`),
  };
  const all = readOrders(['resume aaaaaaaa', 'suspend bbbbbbbb', 'resume cccccccc', 'resume dddddddd', 'resume eeeeeeee', 'resume ffffffff']);
  assert.deepEqual(await carryOut(all, host, true), [
    'Resumed /fix-bug: Failed',
    'Suspended /fix-bug: Busy',
    'Could not resume /fix-bug: Finished: it is completed',
    'Could not resume /fix-bug: Chat: it belongs to the chat, which is busy with this question. If it is in this conversation, just say "go on". Otherwise use the Runs page',
    'Could not resume eeeeeeee: there is no such run',
    'Could not resume /fix-bug: Gone: the folder no longer exists',
  ]);
  assert.deepEqual(await carryOut(readOrders(['resume dddddddd', 'resume bbbbbbbb', 'abort aaaaaaaa']), host, false), [
    'Resumed /fix-bug: Chat',
    'Could not resume /fix-bug: Busy: it is working',
    'Gave up /fix-bug: Failed',
  ]);
  assert.deepEqual(did, ['resume aaaaaaaa-1', 'suspended bbbbbbbb-1', 'resume dddddddd-1', 'aborted aaaaaaaa-1']);
});
