import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { WorkTracker, type TrackedTeam } from '@antiphon/core/board/workTracker';
import { LocalBoard } from '@antiphon/core/board/localBoard';
import type { HubContext } from '@antiphon/core/hub/context';
import type { ListedRun, Run, RunAgent } from '@antiphon/shared/runs/api';
import { runsHandlers } from '@antiphon/core/runs/handlers';
import { agentsToRead, filesToRead } from '@antiphon/shared/runs/toRead';
import { RunStore } from '@antiphon/core/runs/store';
import type { TaskInfo } from '@antiphon/shared/types';
import { fakeConversation, tick } from '../helpers/conversation';
import { openHub } from '../helpers/hub';

const TEAM: TrackedTeam = {
  name: '/look',
  steps: [
    { title: 'Search', agents: ['Explore'] },
    { title: 'Write', agents: ['writer'] },
  ],
  offBoard: true,
};
const run = (id: string, more: Partial<ListedRun> = {}): ListedRun => ({
  id,
  workflow: '/look',
  steps: TEAM.steps,
  at: 0,
  state: 'done',
  title: `Run ${id}`,
  request: `Run ${id}`,
  agent: 'claude',
  session: `s-${id}`,
  folder: '/p',
  agents: [],
  started: 1,
  updated: Date.now(),
  thisProject: true,
  ...more,
});
function folder(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  return dir;
}

function track(t: TestContext) {
  const dir = folder(t);
  const store = new RunStore(path.join(dir, 'runs'));
  let session: string | undefined;
  const tracker = new WorkTracker({ board: () => new LocalBoard(dir), folder: () => dir, info: () => {}, pause: 5, lead: () => ({ agent: 'copilot', session }), save: (r) => store.save(r) });
  const tasks: TaskInfo[] = [];
  return {
    dir,
    store,
    tracker,
    session: (id: string) => (session = id),
    list: () => store.list(dir, (id) => id === tracker.run?.id),
    agent(agentType: string) {
      const task: TaskInfo = { id: `t${tasks.length}`, kind: 'agent', title: 'Go', agentType, status: 'running', startedAt: tasks.length, steps: [] };
      tasks.push(task);
      tracker.tasks([...tasks]);
      return (status: TaskInfo['status'] = 'completed') => {
        Object.assign(task, { status, endedAt: 9, report: 'Found it' });
        tracker.tasks([...tasks]);
      };
    },
  };
}

test('a run is kept from start to end, also without the board', (t) => {
  const { dir, tracker, agent, list, session } = track(t);
  tracker.requested('Find dogs', TEAM);
  assert.deepEqual(list(), []);
  const done = agent('Explore');
  assert.match(tracker.startCard('Dogs'), /not on the board/);
  session('abc');
  assert.deepEqual([list()[0].state, list()[0].live, list()[0].agent], ['working', 'here', 'copilot']);
  done();
  tracker.edited(path.join(dir, 'a.md'), null);
  agent('writer')();
  tracker.text('All done.');
  tracker.turnEnded(false);
  const [r] = list();
  assert.deepEqual([r.state, r.live, r.at, r.summary, r.session, r.pid], ['done', undefined, 1, 'All done.', 'abc', undefined]);
  assert.deepEqual(
    r.agents.map((a) => [a.name, a.status, a.report, a.step]),
    [
      ['Explore', 'completed', 'Found it', 0],
      ['writer', 'completed', 'Found it', 1],
    ],
  );
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false, 'no board');
});

test('what the lead reports at the end is kept, and when that was', (t) => {
  const { store, tracker, agent, list } = track(t);
  tracker.requested('One', TEAM);
  agent('Explore')();
  tracker.finishCard('Done.', { checks: [{ name: 'npm test', result: 'passed' }], next: ['Commit it'] });
  const [r] = list();
  assert.deepEqual([r.state, r.report?.checks?.[0].result, r.report?.next], ['done', 'passed', ['Commit it']]);
  assert.ok(r.ended! >= r.started);
  tracker.resume(r);
  assert.equal(list()[0].ended, undefined, 'it goes on');

  // Kept by an earlier version, in place of the report.
  store.save(
    run('old', {
      agents: [
        {
          id: 'x',
          name: 'writer',
          title: 'Go',
          status: 'completed',
          started: 1,
          report: 'This agent\'s report was delivered to you as a message from "x" (its SubagentHandback call). Read it there; it is not repeated here.',
        },
      ],
    }),
  );
  assert.equal(store.read('old')!.agents[0].report, undefined);
});

test('stopping suspends, an error fails, and leaving suspends too', (t) => {
  const { tracker, agent, list } = track(t);
  const states = () => list().map((r) => r.state);
  tracker.requested('One', TEAM);
  const stop = agent('Explore');
  stop('stopped');
  tracker.turnEnded(true);
  assert.deepEqual(states(), ['suspended']);
  tracker.requested('Go on after all', TEAM);
  assert.deepEqual(states(), ['working'], 'the next message goes on with it');
  tracker.turnEnded(true, 'No more tokens');
  assert.deepEqual([states(), list()[0].problem], [['failed'], 'No more tokens']);
  tracker.requested('Again', TEAM);
  assert.equal(list()[0].problem, undefined);
  agent('Explore');
  tracker.left();
  assert.deepEqual([states(), list()[0].agents.map((a) => a.status)], [['suspended'], ['stopped', 'stopped']]);

  tracker.resume(list()[0]);
  agent('writer');
  assert.deepEqual([states(), list()[0].at, list()[0].agents.length], [['working'], 1, 3], 'the same run goes on');
  tracker.end('aborted');
  agent('writer');
  assert.deepEqual([states(), tracker.run], [['aborted'], undefined]);
});

test('runs of other windows are live only while those are open', async (t) => {
  const store = new RunStore(folder(t));
  const file = (r: Run) => path.join((store as any).dir, `${r.id}.json`);
  const other = spawn('sleep', ['30']);
  t.after(() => other.kill());
  for (const [id, pid, more] of [
    ['open', other.pid, {}],
    ['gone', 2 ** 30, {}],
    ['mine', process.pid, {}],
    ['restarted', other.pid, { updated: 5 }],
  ] as const) {
    const r = run(id, { state: 'working', ...more });
    store.save(r);
    fs.writeFileSync(file(r), JSON.stringify({ ...r, pid }));
  }
  fs.writeFileSync(file(run('broken')), '{');
  const seen = Object.fromEntries(store.list('/q', () => false).map((r) => [r.id, [r.state, r.live, r.thisProject]]));
  assert.deepEqual(seen, { open: ['working', 'elsewhere', false], gone: ['suspended', undefined, false], mine: ['suspended', undefined, false], restarted: ['suspended', undefined, false] });
  assert.throws(() => store.delete('../x'), /no such run/);

  let news = 0;
  const watch = store.watch(() => news++);
  t.after(() => watch.dispose());
  await tick(50);
  store.save(run('new'));
  for (let i = 0; i < 40 && !news; i++) await tick(50);
  assert.ok(news);
});

test('the page can not touch a run of another window, and never deletes a live one', async (t) => {
  const store = new RunStore(folder(t));
  const did: string[] = [];
  const other = spawn('sleep', ['30']);
  t.after(() => other.kill());
  for (const r of [run('old', { state: 'suspended' }), run('here', { state: 'waiting' }), run('there', { state: 'working' })]) store.save(r);
  const there = path.join((store as any).dir, 'there.json');
  fs.writeFileSync(there, JSON.stringify({ ...run('there', { state: 'working' }), pid: other.pid }));
  const h = runsHandlers({
    cwd: () => '/p',
    runs: {
      store,
      background: () => undefined,
      elsewhere: () => [],
      inChat: (id: string) => id === 'here',
      end: async (_id: string, how: string) => void did.push(how),
      open: async (r: Run) => void did.push(`open ${r.id}`),
      resume: async (r: Run) => void did.push(`resume ${r.id}`),
    },
  } as unknown as HubContext);
  await assert.rejects(async () => h['runs.end']({ id: 'there', how: 'aborted' }), /in another window/);
  await assert.rejects(async () => h['runs.resume']({ id: 'here' }), /still running/);
  await h['runs.resume']({ id: 'old' });
  await h['runs.end']({ id: 'here', how: 'suspended' });
  assert.deepEqual(did, ['resume old', 'suspended']);
  await h['runs.end']({ id: 'old', how: 'aborted' });
  const saved = JSON.parse(fs.readFileSync(path.join((store as any).dir, 'old.json'), 'utf8'));
  assert.deepEqual([saved.state, 'live' in saved, 'thisProject' in saved], ['aborted', false, false]);
  await h['runs.delete']({ ids: ['old', 'here', 'there'] });
  assert.deepEqual((await h['runs.list']()).map((r) => r.id).sort(), ['here', 'there']);
});

test('a conversation suspends, and goes on with what it knows', async () => {
  const { conversation, sent } = fakeConversation();
  const inside = conversation as any;
  const saved: Run[] = [];
  const stopped: string[] = [];
  conversation.saveRun = (r) => saved.push(r);
  conversation.workflow = (name) => (name === 'look' ? { brief: 'The brief', track: TEAM } : undefined);
  inside.session.stopTask = async (id: string) => stopped.push(id);
  await conversation.sendText('/look find dogs');
  inside.showTasks(inside.session, [{ id: 'a', kind: 'agent', title: 'x', agentType: 'Explore', status: 'running', startedAt: 1, steps: [] }]);
  assert.equal(conversation.run?.state, 'working');
  await conversation.endRun('suspended');
  assert.deepEqual([stopped, saved.at(-1)!.state, saved.at(-1)!.session], [['a'], 'suspended', 'x']);
  await conversation.resumeRun(saved.at(-1)!);
  assert.equal(sent.at(-1)!.text, 'Go on with /look from where it stopped.');
  assert.match(sent.at(-1)!.context!, /The brief[\s\S]*"find dogs"[\s\S]*step 1 of 2, "Search"/);
  assert.equal(saved.at(-1)!.state, 'working');
});

test('a conversation suspends also when a sub-agent can’t be stopped by itself', async () => {
  const { conversation, permission, asked } = fakeConversation();
  const inside = conversation as any;
  const saved: Run[] = [];
  let interrupted = 0;
  conversation.saveRun = (r) => saved.push(r);
  conversation.workflow = () => ({ brief: 'The brief', track: TEAM });
  inside.session.stopTask = async () => {
    throw new Error("Copilot can't stop a single task here");
  };
  inside.session.interrupt = async () => void interrupted++;
  inside.session.once = (_turnEnd: string, ended: () => void) => ended();
  await conversation.sendText('/look find dogs');
  inside.showTasks(inside.session, [{ id: 'a', kind: 'agent', title: 'x', agentType: 'Explore', status: 'running', startedAt: 1, steps: [] }]);
  inside.session.busy = true;
  permission('a.txt');
  await tick();
  assert.ok(asked());
  await conversation.endRun('suspended');
  assert.deepEqual([interrupted, saved.at(-1)!.state, asked()], [1, 'suspended', undefined]);
});

const SPEC =
  '# Plan\n\n[to the end](#the-end) [code](../../src/a.ts#L4) [web](http://a.b)\n\n- [x] One\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<img src=x onerror=alert(1)>\n\n![Sketch](sketch.png)\n\n## The end\n';
const question = { id: 1, kind: 'question' as const, number: 1, total: 1, question: 'Do you approve the spec?', header: '', multiSelect: false, options: [] };

async function page(t: TestContext, runs: ListedRun[]) {
  const state = { runs };
  const p = await openHub('runs', {
    'accounts.signedIn': () => [],
    'agents.list': () => ({ agents: [], projectDir: '', userDir: '' }),
    'workflows.list': () => ({ workflows: [], projectDir: '', userDir: '' }),
    'workflows.teamSettings': () => [],
    'workflows.asking': () => ({ connected: {}, places: {} }),
    'workflows.ready': () => [],
    'workflows.teamTrack': () => true,
    'runs.list': () => state.runs,
    'runs.showAgent': ({ agent }) => agent !== 'p',
    'runs.end': () => {},
    'runs.resume': () => {},
    'runs.open': () => {},
    'runs.delete': ({ ids }) => void (state.runs = state.runs.filter((r) => !ids.includes(r.id))),
    'hub.confirm': () => true,
    'hub.openFile': () => {},
    'hub.openUrl': () => {
      throw new Error('only https links can be opened');
    },
    'runs.readFile': () => SPEC,
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(10);
  return {
    ...p,
    state,
    titles: () => p.all('.entry strong').map((x) => x.textContent),
    show: (id: string) => p.$(`[data-key="open.${id}"]`).click(),
    did: () => p.calls.filter((c) => c.name.startsWith('runs.') && c.name !== 'runs.list').map((c) => [c.name, c.args[0]]),
  };
}

test('the page shows runs by state, workflow and project', async (t) => {
  const p = await page(t, [
    run('a', { state: 'working', live: 'here' }),
    run('b'),
    run('c', { workflow: '/other', state: 'failed', problem: 'No more tokens' }),
    run('d', { thisProject: false, folder: '/q' }),
  ]);
  assert.equal(p.text('[data-tab=runs] .count'), '1');
  assert.deepEqual(p.titles(), ['Run a', 'Run b', 'Run c']);
  assert.deepEqual(
    p.all('[data-key="runs.state"] option').map((x) => x.textContent),
    ['All states (3)', 'In line (0)', 'Working (1)', 'Your turn (0)', 'Suspended (0)', 'Completed (1)', 'Aborted (0)', 'Failed (1)'],
  );
  p.fill('[data-key="runs.state"]', 'failed');
  assert.deepEqual(p.titles(), ['Run c']);
  assert.match(p.text('.detail'), /No more tokens/);
  p.fill('[data-key="runs.state"]', 'suspended');
  assert.match(p.text('.detail'), /No runs match/);
  p.fill('[data-key="runs.state"]', '');
  p.fill('[data-key="runs.workflow"]', '/look');
  p.fill('[data-key="runs.scope"]', 'all');
  assert.deepEqual(p.titles(), ['Run a', 'Run b', 'Run d']);
  p.state.runs = p.state.runs.slice(1);
  p.post({ type: 'changed', topic: 'runs' });
  await p.settle(10);
  assert.deepEqual([p.titles(), p.$('[data-tab=runs] .count')], [['Run b', 'Run d'], null], 'it follows by itself');
});

test('a failed run can be given up, as it may go on by itself after a limit', async (t) => {
  const p = await page(t, [run('a', { state: 'failed', failure: { kind: 'limit' } })]);
  p.show('a');
  assert.deepEqual(
    p.all('.runDetails .toolbar button').map((b) => b.textContent),
    ['Resume', 'Open chat', 'Abort', 'Delete…'],
  );
});

test('a run has the buttons that make sense for its state, and history can be deleted', async (t) => {
  const p = await page(t, [run('a', { state: 'working', live: 'here' }), run('b', { state: 'suspended' }), run('c'), run('d', { state: 'waiting', live: 'elsewhere' })]);
  const buttons = ['a', 'b', 'c', 'd'].map((id) => (p.show(id), p.all('.runDetails .toolbar button').map((b) => b.textContent)));
  assert.deepEqual(buttons, [['Open chat', 'Suspend', 'Abort'], ['Resume', 'Open chat', 'Abort', 'Delete…'], ['Open chat', 'Delete…'], []]);
  p.show('a');
  p.$('[data-key="runs.Suspend.a"]').click();
  p.show('b');
  p.$('[data-key="runs.Resume.b"]').click();
  await p.settle(10);
  p.button('Delete these 2').click();
  await p.settle(10);
  assert.deepEqual(p.did(), [
    ['runs.end', { id: 'a', how: 'suspended' }],
    ['runs.resume', { id: 'b' }],
    ['runs.delete', { ids: ['b', 'c'] }],
  ]);
  assert.deepEqual(p.titles(), ['Run a', 'Run d']);
});

test('a run is a picture of its steps, whose agents open in the agent map', async (t) => {
  const agent = (id: string, name: string, more: Partial<RunAgent>): RunAgent => ({ id, name, title: `Task ${id}`, status: 'completed', started: 1, ended: 5000, report: `Report ${id}`, ...more });
  const steps = [
    { title: 'Plan', agents: ['Plan'] },
    { title: 'Approve', agents: [] },
    { title: 'Build', agents: ['developer', 'crew:tester'] },
    { title: 'Review', agents: ['reviewer'] },
  ];
  const agents = [
    agent('p', 'Plan', { step: 0 }),
    agent('d1', 'developer', { step: 2 }),
    agent('v', 'reviewer', { step: 3, by: 'Copilot', started: 6000, ended: 7000 }),
    agent('d2', 'developer', { step: 2, status: 'running', started: 8000, ended: undefined, report: undefined }),
  ];
  const p = await page(t, [
    run('a', { steps, agents, at: 2, state: 'working', live: 'here', inMap: true }),
    run('old', { steps, at: 3, agents: [agent('d1', 'developer', {}), agent('x', 'stranger', {})] }),
  ]);
  p.show('a');
  const nodes = () => p.all('.stepsFlat .node').map((n) => `${n.getAttribute('role')} ${n.getAttribute('aria-label')}`);
  assert.deepEqual(nodes(), [
    'button Team lead, Claude',
    'img 1. Plan, Done',
    'button Plan, Done, 5 s',
    'img 2. Approve, Done',
    'img 3. Build, Working',
    'button developer, Working · 2×',
    'img tester, Not started',
    'img 4. Review, Next',
    'button reviewer, Copilot · Done, 1 s',
  ]);
  assert.equal(p.all('.stepsFlat .line.live').length, 2, 'to the step and to the agent that work');
  const click = async (key: string) => {
    p.$(`[data-key="picture.${key}"]`).dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }));
    await p.settle(10);
  };
  await click('a.d2 8000');
  await click('a.lead');
  assert.deepEqual(p.did(), [
    ['runs.showAgent', { id: 'a', agent: 'd2' }],
    ['runs.showAgent', { id: 'a', agent: undefined }],
  ]);
  assert.equal(p.all('.runAgent[open]').length, 0);
  // The map has forgotten this one.
  await click('a.p 1');
  assert.match(p.text('.runAgent[open]'), /Report p/);

  p.show('old');
  p.$('[data-key="runs.part.steps.old"]').click();
  assert.deepEqual(
    nodes(),
    ['img Team lead, Claude', 'img 1. Plan, Done', 'img 2. Approve, Done', 'img 3. Build, Done', 'button developer, Done, 5 s', 'img 4. Review, Done'],
    'from before steps were noted',
  );
  await click('old.d1 1');
  assert.match(p.text('.runAgent[open]'), /Report d1/);
});

test('a run that is done shows its report, and the rest in parts', async (t) => {
  const min = 60_000;
  const agent = (id: string, name: string, step: number, from: number, to: number, more: Partial<RunAgent> = {}): RunAgent => ({
    id,
    name,
    step,
    title: `Task ${id}`,
    status: 'completed',
    started: from * min,
    ended: to * min,
    report: `Report **${id}**`,
    ...more,
  });
  const steps = [
    { title: 'Build', agents: ['developer'] },
    { title: 'Approve', agents: [] },
    { title: 'Review', agents: ['reviewer'] },
  ];
  const agents = [
    agent('d1', 'developer', 0, 1, 5),
    agent('d2', 'developer', 0, 2, 4),
    agent('v1', 'reviewer', 2, 5, 6, { by: 'Copilot' }),
    agent('d3', 'developer', 0, 6, 8),
    agent('v2', 'reviewer', 2, 8, 9, { by: 'Copilot' }),
  ];
  const base = { steps, agents, at: 2, request: 'Please build it', plan: '1. Build', started: 0, ended: 70 * min, files: [{ path: 'src/a.ts', made: true }], cwd: '/copy' };
  const report: Run['report'] = {
    checks: [
      { name: 'npm test', result: 'passed', detail: '12 tests' },
      { name: 'Lint', result: 'failed' },
      { name: 'On a phone', result: 'skipped' },
    ],
    look: [
      { title: 'Small', why: 'Taste', severity: 'low' },
      { title: 'Guess', why: 'No `limit` was named', where: 'src/a.ts:4', severity: 'high' },
    ],
    next: ['Commit it'],
  };
  const p = await page(t, [run('a', { ...base, state: 'working', live: 'here' }), run('plain', { ...base, ended: undefined, summary: 'It **works**. <img src=x>' })]);
  const parts = () => p.all('.parts .part').map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`);
  p.show('a');
  assert.deepEqual(parts(), ['Steps*', 'Agents (5)', 'Request and plan', 'Files'], 'no report yet');

  p.state.runs = [run('a', { ...base, report, summary: 'Done' }), p.state.runs[1]];
  p.post({ type: 'changed', topic: 'runs' });
  await p.settle(10);
  assert.deepEqual(parts(), ['Report*', 'Steps', 'Agents (5)', 'Request and plan', 'Files'], 'it comes by itself');
  const rows = (n: number) => [...p.all('.reportTable')[n].querySelectorAll('tbody tr')].map((r: any) => [...r.children].map((c: any) => c.textContent));
  assert.deepEqual(
    p.all('.reportTiles > div').map((x) => x.textContent),
    ['Took1 h 10 min', 'Agents started5', 'Checks passed1 of 2', 'To look at2'],
  );
  assert.deepEqual(
    p.all('.reportLook strong').map((x) => x.textContent),
    ['Guess', 'Small'],
    'what matters most is first',
  );
  assert.deepEqual(rows(0), [
    ['npm test', 'Passed', '12 tests'],
    ['Lint', 'Failed', ''],
    ['On a phone', 'Skipped', ''],
  ]);
  assert.deepEqual(
    rows(1),
    [
      ['1. Build', 'developer (Claude), started 3 times', '2', '6 min'],
      ['2. Approve', 'You', '', ''],
      ['3. Review', 'reviewer (Copilot), started 2 times', '2', '2 min'],
    ],
    'agents at the same time count once',
  );

  p.$('.reportLook .link').click();
  p.$('[data-key="runs.part.agents.a"]').click();
  assert.equal(p.$('.runAgent .md strong').textContent, 'd1');
  p.show('plain');
  assert.deepEqual([p.$('.runPart .md strong').textContent, p.$('.runPart img'), p.all('.reportTiles > div').length], ['works', null, 2], 'without what the lead adds, and never as HTML');
  p.show('a');
  assert.ok(parts().includes('Agents (5)*'), 'the choice stays');
  await p.settle(10);
  p.state.runs = [
    run('all', {
      ...base,
      allFiles: true,
      files: [
        { path: 'src/a.ts', made: true },
        { path: 'old.ts', made: false, gone: true },
      ],
    }),
  ];
  p.post({ type: 'changed', topic: 'runs' });
  await p.settle(10);
  assert.match(p.text('.reportTiles'), /Files changed2/);
  p.$('[data-key="runs.part.files.all"]').click();
  assert.match(p.text('.runPart'), /Everything that changed/);
  assert.deepEqual(
    p.all('.runFiles li').map((x) => [x.textContent, !!x.querySelector('button')]),
    [
      ['src/a.ts new', true],
      ['old.ts deleted', false],
    ],
  );
  assert.deepEqual(
    p.calls.filter((c) => c.name === 'hub.openFile').map((c) => c.args[0].path),
    ['/copy/src/a.ts:4'],
  );
});

test('what needs the user is there whichever part is shown', async (t) => {
  const p = await page(t, [
    run('a', {
      state: 'waiting',
      live: 'here',
      agents: [{ id: 'x', name: 'writer', title: 'Go', status: 'completed', started: 1, ended: 5 }],
      talk: { said: 'Shall I?', now: [], ask: { id: 1, kind: 'question', number: 1, total: 1, question: 'Go on?', header: '', multiSelect: false, options: [] } },
    }),
  ]);
  p.$('[data-key="runs.part.agents.a"]').click();
  assert.match(p.text('.runAsk'), /Go on\?/);
});

test('above a question is what it is about: the spec, and who wrote it', async (t) => {
  const writer: RunAgent = { id: 'w', name: 'crew:spec-writer', title: 'Write', status: 'completed', started: 1, ended: 5, step: 0, report: 'My report' };
  const waits = {
    state: 'waiting' as const,
    live: 'here' as const,
    at: 1,
    cwd: '/copy',
    steps: [
      { title: 'Plan', agents: ['spec-writer'] },
      { title: 'Approve', agents: [] },
    ],
    talk: { said: '', now: [], ask: question },
  };
  const files = [{ path: 'antiphon/specs/x/spec.md', made: true }];
  const p = await page(t, [
    run('a', { ...waits, inMap: true, agents: [writer], files }),
    run('two', {
      ...waits,
      agents: [writer, { ...writer, id: 'p', name: 'spec-reviewer', started: 6, ended: 9 }],
      files: [
        { path: 'notes/plan.md', made: true },
        { path: 'specs/a/spec.md', made: false },
        { path: 'specs/b/spec.md', made: true },
      ],
    }),
    run('none', { ...waits, files: [{ path: 'README.md', made: false }] }),
    run('allow', { ...waits, agents: [writer], files, talk: { said: '', now: [], ask: { id: 2, kind: 'permission', title: 'Push?', detail: '' } } }),
  ]);
  const inBox = () => p.all('.runAsk button, .runAsk > strong').map((b) => b.textContent);
  p.show('two');
  assert.deepEqual(inBox().slice(0, 6), ['View Spec: a', 'View Spec: b', 'View plan.md', 'View Session: spec-writer', 'View Session: spec-reviewer', 'Do you approve the spec?']);
  p.button('View Session: spec-writer').click();
  await p.settle(10);
  assert.match(p.text('.runAgent[open]'), /My report/, 'the map does not have it');
  p.show('none');
  assert.equal(inBox()[0], 'Do you approve the spec?');
  p.show('allow');
  assert.deepEqual(inBox(), ['Push?', 'Allow', 'Deny']);

  p.show('a');
  assert.deepEqual(inBox().slice(0, 3), ['View Spec', 'View Session', 'Do you approve the spec?']);
  p.button('View Session').click();
  const open = async () => {
    p.button('View Spec').click();
    await p.settle(10);
  };
  await open();
  assert.deepEqual(p.did(), [
    ['runs.showAgent', { id: 'a', agent: 'w' }],
    ['runs.readFile', { id: 'a', path: 'antiphon/specs/x/spec.md' }],
  ]);
  const inside = (selector: string) => p.all(`.fileDialog .filePage ${selector}`);
  assert.deepEqual([inside('h1')[0].textContent, inside('input')[0].checked, inside('td').length], ['Plan', true, 2]);
  assert.equal(inside('img').length, 0, 'HTML is only text, and a picture is a link');
  assert.match(p.text('.fileDialog .html'), /onerror/);
  p.post({ type: 'changed', topic: 'runs' });
  await p.settle(10);
  let to = '';
  p.window.HTMLElement.prototype.scrollIntoView = function () {
    to = this.textContent;
  };
  inside('a')[0].click();
  assert.deepEqual([to, p.all('.fileDialog').length], ['The end', 1], 'it stays open');
  inside('a')[1].click();
  await open();
  p.button('Sketch').click();
  await open();
  p.button('Open file').click();
  await p.settle(10);
  assert.deepEqual(
    p.calls.filter((c) => c.name === 'hub.openFile').map((c) => c.args[0].path),
    ['/copy/antiphon/src/a.ts:4', '/copy/antiphon/specs/x/sketch.png', '/copy/antiphon/specs/x/spec.md'],
  );
  await open();
  inside('a')[2].click();
  await p.settle(10);
  assert.deepEqual([p.all('.fileDialog').length, p.$('#problem').hidden], [0, false], 'a problem can be seen');
  await open();
  p.post({ type: 'show', tab: 'runs', entry: 'two' });
  await p.settle(10);
  assert.equal(p.all('.fileDialog').length, 0);
});

test('only what was written since the last approval is offered to read', () => {
  const agent = (name: string, step: number | undefined, ended: number, status: RunAgent['status'] = 'completed'): RunAgent => ({
    id: `${name}${ended}`,
    name,
    title: '',
    status,
    started: ended - 1,
    ended,
    step,
  });
  const steps = [['writer'], [], ['developer'], ['reviewer'], []].map((agents) => ({ title: '', agents }));
  const agents = [agent('writer', 0, 2), agent('developer', 2, 4), agent('reviewer', 3, 6), agent('developer', 2, 8), agent('reviewer', 3, 10, 'failed')];
  const at = (n: number) => agentsToRead({ steps, agents, at: n }).map((a) => a.id);
  assert.deepEqual([at(0), at(1), at(2), at(4)], [['writer2'], ['writer2'], ['developer8'], ['reviewer6', 'developer8']]);
  assert.deepEqual(
    agentsToRead({ steps, at: 1, agents: [agent('b', undefined, 9), agent('a', undefined, 3)] }).map((a) => a.id),
    ['b9'],
  );
  const made = (path: string, more = {}) => ({ path, made: true, ...more });
  assert.deepEqual(filesToRead({}), []);
  assert.deepEqual(filesToRead({ files: [made('a.md'), made('b.ts'), made('old/spec.md', { gone: true }), made('/else/spec.md'), made('b.md'), made('c.md'), made('s/spec.md', { made: false })] }), [
    's/spec.md',
    'a.md',
    'b.md',
  ]);
});

test('the page can read only Markdown files of a run, in the folder where it works', async (t) => {
  const dir = folder(t);
  const cwd = path.join(dir, 'copy');
  fs.mkdirSync(cwd);
  const write = (name: string, text: string) => fs.writeFileSync(path.join(cwd, name), text);
  write('spec.md', '# Yes');
  write('other.md', 'not of the run');
  write('code.ts', 'x');
  write('big.md', 'x'.repeat(1_000_001));
  fs.writeFileSync(path.join(dir, 'secret.md'), 'secret');
  fs.symlinkSync(path.join(dir, 'secret.md'), path.join(cwd, 'link.md'));
  const store = new RunStore(path.join(dir, 'runs'));
  const files = ['spec.md', 'code.ts', 'big.md', 'link.md', '../secret.md', 'lost.md'].map((name) => ({ path: name, made: true }));
  store.save(run('a', { cwd, files: [...files, { path: 'gone.md', made: false, gone: true }] }));
  const h = runsHandlers({ cwd: () => '/p', runs: { store, background: () => undefined, elsewhere: () => [], inChat: () => false, jobs: () => undefined } } as unknown as HubContext);
  const read = async (name: string, id = 'a') => h['runs.readFile']({ id, path: name });
  assert.equal(await read('spec.md'), '# Yes');
  for (const name of ['other.md', 'code.ts', 'gone.md']) await assert.rejects(read(name), /not a Markdown file that this run/, name);
  for (const name of ['link.md', '../secret.md']) await assert.rejects(read(name), /outside/, name);
  await assert.rejects(read('big.md'), /too large/);
  await assert.rejects(read('lost.md'), /no longer there/);
  await assert.rejects(read('spec.md', 'b'), /no longer in the list/);
});

test('in the middle of a click a run is not drawn again', async (t) => {
  const p = await page(t, [run('a', { state: 'working', live: 'here' })]);
  p.show('a');
  const before = p.$('[data-key="runs.Suspend.a"]');
  before.dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }));
  p.state.runs = [run('a', { title: 'Renamed', state: 'working', live: 'here' })];
  p.post({ type: 'changed', topic: 'runs' });
  await p.settle(10);
  assert.equal(before.isConnected, true);
  before.dispatchEvent(new p.window.Event('pointerup', { bubbles: true }));
  await p.settle(10);
  assert.deepEqual(p.titles(), ['Renamed']);
});

test('a run can be resumed with another model of its agent, in the chat or in the background', async (t) => {
  const store = new RunStore(folder(t));
  store.save(run('chat', { state: 'failed' }));
  store.save(run('behind', { state: 'suspended', background: 'copy' }));
  const did: unknown[] = [];
  const background = { has: () => false, shown: () => [], talk: () => undefined, resume: (r: Run) => void did.push(['background', r.id, r.model]) };
  const h = runsHandlers({
    cwd: () => '/p',
    runs: { store, background: () => background, elsewhere: () => [], inChat: () => false, resume: async (r: Run, model?: string) => void did.push(['chat', r.id, model]) },
  } as unknown as HubContext);
  await h['runs.resume']({ id: 'chat', model: 'sonnet' });
  await h['runs.resume']({ id: 'behind', model: 'sonnet' });
  await h['runs.resume']({ id: 'behind', model: ' ' });
  assert.deepEqual(did, [
    ['chat', 'chat', 'sonnet'],
    ['background', 'behind', 'sonnet'],
    ['background', 'behind', undefined],
  ]);
});

test('a conversation resumed with another model keeps its history, and the chat does not remember the model', async () => {
  const { conversation, sent } = fakeConversation();
  const inside = conversation as any;
  const saved: Run[] = [];
  const settings: unknown[] = [];
  conversation.saveRun = (r) => saved.push(r);
  conversation.on('setting', (key: string, value: string) => settings.push([key, value]));
  conversation.workflow = (name) => (name === 'look' ? { brief: 'The brief', track: TEAM } : undefined);
  const models: (string | undefined)[] = [];
  inside.session.setModel = async (m: string | undefined) => (models.push(m), m);
  inside.session.contextUsage = async () => undefined;
  inside.session.stopTask = async () => {};
  await conversation.sendText('/look find dogs');
  inside.showTasks(inside.session, [{ id: 'a', kind: 'agent', title: 'x', agentType: 'Explore', status: 'running', startedAt: 1, steps: [] }]);
  await conversation.endRun('suspended');
  await conversation.resumeRun(saved.at(-1)!, 'sonnet');
  assert.deepEqual([models, settings, saved.at(-1)!.model, saved.at(-1)!.state], [['sonnet'], [], 'sonnet', 'working']);
  assert.equal(sent.at(-1)!.text, 'Go on with /look from where it stopped.');
});

test('the page resumes a stopped run with the model chosen next to Resume', async (t) => {
  const state = { runs: [run('b', { state: 'failed', model: 'opus' })] };
  const p = await openHub('runs', {
    'accounts.signedIn': () => ['claude'],
    'accounts.models': () => [
      { value: '', label: 'Default', description: '', efforts: [] },
      { value: 'sonnet', label: 'Sonnet 4.6', description: '', efforts: [] },
    ],
    'runs.list': () => state.runs,
    'runs.resume': () => {},
    'runs.showAgent': () => false,
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(10);
  p.$('[data-key="open.b"]').click();
  await p.settle(10);
  assert.match(p.text('.detail'), /· with opus ·/);
  const picker = '[data-key="runs.model.b"]';
  assert.deepEqual(
    p.all(`${picker} option`).map((o) => o.textContent),
    ['With its model: opus', 'Sonnet 4.6'],
  );
  p.fill(picker, 'sonnet');
  p.$('[data-key="runs.Resume.b"]').click();
  await p.settle(10);
  assert.deepEqual(
    p.calls.filter((c) => c.name === 'runs.resume').map((c) => c.args[0]),
    [{ id: 'b', model: 'sonnet' }],
  );
});

test('the report shows where the time went, and what the run used as its lead reported it', async (t) => {
  const min = 60_000;
  const steps = [
    { title: 'Build', agents: ['developer'] },
    { title: 'Review', agents: ['reviewer'] },
  ];
  const agents: RunAgent[] = [
    { id: 'd1', name: 'developer', step: 0, title: 'Build', status: 'completed', started: 10 * min, ended: 40 * min, tokens: 120_000 },
    { id: 'v1', name: 'reviewer', step: 1, title: 'Review', status: 'completed', started: 45 * min, ended: 55 * min, by: 'Copilot' },
  ];
  const usage = {
    'claude-opus <img src=x>': { input: 2_000, output: 30_000, cacheRead: 900_000, cacheWrite: 98_000, cost: 3.5 },
    'claude-haiku': { input: 1_000, output: 500, cacheRead: 0, cacheWrite: 0, cost: 0.004 },
  };
  const p = await page(t, [
    run('a', { steps, agents, started: 0, ended: 60 * min, waited: 5 * min, usage, summary: 'Done' }),
    run('c', { steps, agents: [], agent: 'copilot', started: 0, ended: 10 * min, summary: 'Done' }),
  ]);
  p.show('a');
  const tiles = () => p.all('.reportTiles > div').map((x) => x.textContent);
  assert.deepEqual(tiles().slice(0, 4), ['Took1 h 0 min', 'Waited for you5 min', 'Cost$3.50', 'Agents started2']);
  assert.match(p.text('.reportTimeline p'), /^1 h 0 min, of which 5 min waiting for you, from .+ to .+$/);
  assert.deepEqual(
    p.all('.reportLegend li').map((x) => x.textContent),
    ['Lead alone: 15 min', '1. Build: 30 min', '2. Review: 10 min', 'Waiting for you: 5 min'],
  );
  assert.deepEqual(
    p.all('.reportPhases span').map((x) => (x as HTMLElement).style.width),
    ['25%', '50%', '16.6667%', '8.33333%'],
  );
  assert.deepEqual(tiles().slice(-5), ['Cost$3.50', 'All input tokens1,001,000', 'Cache hit rate89.9%', 'Cost of the cacheNot reported', 'Output tokens30,500']);
  assert.deepEqual([...p.all('.reportTable').at(-3)!.querySelectorAll('th')].map((x) => x.textContent).slice(1, 2), ['Input, not cached']);
  const rows = (n: number) => [...p.all('.reportTable')[n].querySelectorAll('tbody tr')].map((r: any) => [...r.children].map((c: any) => c.textContent));
  const tables = p.all('.reportTable').length;
  assert.deepEqual(
    rows(tables - 3),
    [
      ['claude-opus <img src=x>', '2,000', '98,000', '900,000', '30,000', '$3.50'],
      ['claude-haiku', '1,000', '0', '0', '500', 'under $0.01'],
      ['All', '3,000', '98,000', '900,000', '30,500', '$3.50'],
    ],
    'the most expensive first',
  );
  assert.equal(p.$('.runPart img'), null, 'never as HTML');
  assert.deepEqual(rows(tables - 1), [
    ['developer (Claude)', '1. Build', '120,000'],
    ['reviewer (Copilot)', '2. Review', 'Not reported'],
  ]);
  assert.match(p.text('.runPart'), /an estimate, not a bill[\s\S]*Agents that Copilot ran are not counted/);

  p.show('c');
  assert.match(p.text('.runPart'), /Copilot doesn't report tokens or cost/);
  assert.doesNotMatch(tiles().join(), /Cost/);
});

test("in the report, a pause is not the lead's time, and an agent belongs to whoever led when it started", async (t) => {
  const min = 60_000;
  const steps = [{ title: 'Build', agents: ['developer'] }];
  const agents: RunAgent[] = [
    { id: 'd1', name: 'developer', step: 0, title: 'Build', status: 'completed', started: 10 * min, ended: 20 * min, tokens: 1_000 },
    { id: 'd2', name: 'developer', step: 0, title: 'Build', status: 'completed', started: 14 * 60 * min + 30 * min, ended: 14 * 60 * min + 40 * min },
  ];
  const leads = [
    { agent: 'claude' as const, from: 0 },
    { agent: 'codex' as const, from: 14 * 60 * min, reason: 'limit' as const },
  ];
  const usage = { 'claude-opus': { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.5 } };
  const p = await page(t, [run('a', { steps, agents, leads, agent: 'codex', started: 0, ended: 14 * 60 * min + 50 * min, paused: 14 * 60 * min, usage, summary: 'Done' })]);
  p.show('a');
  assert.match(p.text('.reportTimeline p'), /^14 h 50 min, of which 14 h 0 min stopped, from/);
  assert.deepEqual(
    p.all('.reportLegend li').map((x) => x.textContent),
    ['Lead alone: 30 min', '1. Build: 20 min', 'Stopped or waiting for a usage limit: 14 h 0 min'],
    'not 14 h for the lead',
  );
  const rows = [...p.all('.reportTable').at(-1)!.querySelectorAll('tbody tr')].map((r: any) => r.children[0].textContent);
  assert.deepEqual(rows, ['developer (Claude)', 'developer (Codex)']);
  assert.match(p.text('.runPart'), /As Claude Code reported it[\s\S]*What Codex led is not in here/);
});

test("the report counts Antigravity's tokens, and says that the cost is without it", async (t) => {
  const steps = [{ title: 'Review', agents: ['reviewer'] }];
  const agents: RunAgent[] = [{ id: 'v1', name: 'reviewer', step: 0, title: 'Review', status: 'completed', started: 1, ended: 60_000, by: 'Antigravity', tokens: 12_412 }];
  const claude = { 'claude-opus': { input: 1_000, output: 1, cacheRead: 0, cacheWrite: 0, cost: 2 } };
  const gemini = { gemini: { input: 500, output: 20, cacheRead: 3_000, cacheWrite: 0 } };
  const p = await page(t, [
    run('a', { steps, agents, started: 0, ended: 60_000, usage: { ...gemini, ...claude }, summary: 'Done' }),
    run('b', { steps, agents: [], agent: 'antigravity', started: 0, ended: 60_000, usage: gemini, summary: 'Done' }),
    run('old', { steps, agents: [{ ...agents[0], tokens: undefined }], started: 0, ended: 60_000, usage: claude, summary: 'Done' }),
  ]);
  const rows = (n: number) => [...p.all('.reportTable').at(n)!.querySelectorAll('tbody tr')].map((r: any) => [...r.children].map((c: any) => c.textContent));
  p.show('a');
  assert.deepEqual(rows(-3), [
    ['claude-opus', '1,000', '0', '0', '1', '$2.00'],
    ['gemini', '500', '0', '3,000', '20', 'Not reported'],
    ['All', '1,500', '0', '3,000', '21', '$2.00'],
  ]);
  assert.deepEqual(rows(-1), [['reviewer (Antigravity)', '1. Review', '12,412']]);
  assert.match(p.text('.runPart'), /The cost is only Claude's: Antigravity reports tokens, but no cost/);
  assert.doesNotMatch(p.text('.runPart'), /not counted/);
  p.show('b');
  assert.match(p.text('.runPart'), /Antigravity reports tokens, but no cost/);
  assert.doesNotMatch(p.text('.runPart'), /As Claude Code reported|is not in here/);
  p.show('old');
  assert.match(p.text('.runPart'), /Agents that Antigravity ran are not counted/);
  assert.doesNotMatch(p.text('.runPart'), /but no cost/);
});

test('the report shows the hit rate and the cost of the cache for each model', async (t) => {
  // The numbers of a real run.
  const usage = {
    'claude-sonnet-5-6': { input: 78_028, output: 458_569, cacheRead: 21_540_468, cacheWrite: 2_631_106, cost: 13.4735578 },
    'claude-opus-5-6': { input: 26_860, output: 137_860, cacheRead: 5_115_967, cacheWrite: 813_485, cost: 8.9676144 },
    gemini: { input: 250, output: 1, cacheRead: 750, cacheWrite: 0 },
  };
  const p = await page(t, [run('a', { agents: [], started: 0, ended: 60_000, usage, summary: 'Done' })]);
  p.show('a');
  const rows = [...p.all('.reportTable').at(-1)!.querySelectorAll('tbody tr')].map((r: any) => [...r.children].map((c: any) => c.textContent));
  assert.deepEqual(rows, [
    ['claude-sonnet-5-6', '88.8%', '$2.15', '$6.58', '$8.73'],
    ['claude-opus-5-6', '85.9%', '$1.02', '$5.08', '$6.10'],
    ['gemini', '75.0%', 'Not reported', 'Not reported', 'Not reported'],
    ['All', '88.2%', '$3.18', '$11.66', '$14.83'],
  ]);
  assert.ok(p.all('.reportTiles > div').some((x) => x.textContent === 'Cost of the cache$14.83'));
});
