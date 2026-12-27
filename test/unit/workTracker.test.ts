import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { BOARD_FILE, LocalBoard } from '@antiphon/core/board/localBoard';
import { workMessage } from '@antiphon/shared/board/workMessage';
import { WorkTracker, type TrackedTeam } from '@antiphon/core/board/workTracker';
import type { Board } from '@antiphon/shared/board/api';
import type { TaskInfo } from '@antiphon/shared/types';
import { listWorkflows, saveWorkflow } from '@antiphon/core/workflows/store';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import { cleanWorkflow, emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { fakeConversation, tick } from '../helpers/conversation';

const TEAM: TrackedTeam = {
  name: '/research',
  steps: [
    { title: 'Search', agents: ['Explore'] },
    { title: 'Your approval', agents: [] },
    { title: 'Write', agents: ['crew:writer'] },
    { title: 'Check', agents: ['general-purpose'] },
  ],
};

function start(t: TestContext) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'track-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const file = path.join(folder, BOARD_FILE);
  const info: string[] = [];
  const tracker = new WorkTracker({ board: () => new LocalBoard(folder), folder: () => folder, info: (x) => info.push(x), pause: 5 });
  const list: TaskInfo[] = [];
  const cards = (): any[] => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).cards : []);
  return {
    folder,
    file,
    info,
    tracker,
    cards,
    board: new LocalBoard(folder),
    agent(agentType: string, title = 'Work') {
      const task: TaskInfo = { id: `t${list.length}`, kind: 'agent', title, agentType, status: 'running', startedAt: list.length, steps: [] };
      list.push(task);
      tracker.tasks([...list]);
      return () => {
        task.status = 'completed';
        tracker.tasks([...list]);
      };
    },
    /** "in-progress working 0" */
    now: () => cards().map((c) => `${c.column} ${c.work?.state} ${c.work?.at}`),
  };
}

test('small talk makes no card, and neither does an agent that is not in the workflow', (t) => {
  const { tracker, agent, cards } = start(t);
  tracker.requested('Hi', TEAM);
  agent('Plan')();
  tracker.turnEnded(false);
  assert.deepEqual(cards(), []);
  tracker.requested('Look it up', undefined);
  agent('Explore')();
  assert.deepEqual(cards(), []);
});

test('one card follows the work from the first agent to the end', (t) => {
  const { folder, tracker, agent, cards, now, info } = start(t);
  tracker.requested('Research electric bikes', TEAM);
  assert.equal(tracker.startCard('Report on electric bikes'), 'The card is on the board, and moves by itself from here.');
  const [a, b] = [agent('Explore'), agent('Explore')];
  assert.deepEqual(now(), ['in-progress working 0'], 'two agents at once are one step');
  (a(), b());
  tracker.asked();
  assert.deepEqual(now(), ['in-review waiting 1']);
  tracker.answered();
  assert.deepEqual(now(), ['in-progress working 1']);
  const write = agent('crew:writer');
  tracker.edited(path.join(folder, 'docs/report.html'), null);
  tracker.edited(path.join(folder, 'docs/report.html'), 'x');
  write();
  const check = agent('general-purpose');
  assert.deepEqual(now(), ['in-progress working 3']);
  check();
  const again = agent('writer');
  assert.deepEqual(now(), ['in-progress working 2'], 'back to an earlier step');
  again();
  agent('general-purpose')();
  tracker.text('Let me look.');
  tracker.toolUsed();
  tracker.text('\n\nThe report is ready.');
  tracker.turnEnded(false);
  assert.deepEqual(now(), ['done done 3']);
  const [card] = cards();
  assert.equal(card.title, 'Report on electric bikes');
  assert.equal(card.description, 'Research electric bikes');
  assert.equal(card.work.summary, 'The report is ready.');
  assert.deepEqual(card.work.files, [{ path: 'docs/report.html', made: true }]);
  assert.deepEqual(info, ['On the board: Report on electric bikes']);

  tracker.requested('Now scooters', TEAM);
  assert.equal(cards().length, 1);
  agent('Explore');
  assert.deepEqual(
    cards().map((c) => c.title),
    ['Report on electric bikes', 'Now scooters'],
    'a new request, also if the lead forgets to say so',
  );
});

test('the number in front of an agent decides its step', (t) => {
  const { tracker, agent, now } = start(t);
  tracker.requested('Go', TEAM);
  agent('general-purpose', 'Step 3: write it');
  assert.deepEqual(now(), ['in-progress working 2']);
});

test('ending before the last step waits for the user, and goes on with the same card', (t) => {
  const { tracker, agent, now } = start(t);
  tracker.requested('Research it', TEAM, true);
  agent('Explore')();
  tracker.text('Shall I go on?');
  tracker.turnEnded(false);
  assert.deepEqual(now(), ['in-review waiting 0']);
  tracker.requested('Yes', undefined); // the workflow was started with its slash command
  agent('writer');
  assert.deepEqual(now(), ['in-progress working 2']);
  tracker.turnEnded(true);
  assert.deepEqual(now(), ['in-progress working 2'], 'agents in the background still work');
  tracker.left();
  assert.deepEqual(now(), ['in-progress stopped 2']);
});

test('a lead that stops after its plan goes on with the same request', (t) => {
  const { tracker, agent, cards, now } = start(t);
  tracker.requested('Compare the two libraries', TEAM);
  tracker.text('The plan: search, ask you, write, check. Starting step 1 now.');
  tracker.turnEnded(false);
  assert.deepEqual(cards(), []);
  tracker.requested('Go on.', TEAM);
  agent('Explore');
  assert.deepEqual(now(), ['in-progress working 0']);
  assert.equal(cards()[0].title, 'Compare the two libraries');
  assert.match(cards()[0].work.plan, /^The plan/);
});

test('waits a moment after the last background agent, because Claude usually goes on', async (t) => {
  const { tracker, agent, now } = start(t);
  tracker.requested('Go', TEAM);
  const done = agent('general-purpose', 'Step 4: check');
  tracker.turnEnded(false);
  done();
  tracker.turnStarted();
  await tick(15);
  assert.deepEqual(now(), ['in-progress working 3']);
  tracker.turnEnded(false);
  assert.deepEqual(now(), ['done done 3']);
});

test('works on the card the user chose instead of making one', (t) => {
  const { tracker, board, agent, cards } = start(t);
  const { id } = board.add('Fix the login', 'status', 'ready');
  const card = (board.load() as Board).cards[0];
  tracker.requested(workMessage(card, board.load() as Board), TEAM);
  tracker.startCard('Something else');
  agent('Explore');
  assert.deepEqual(
    cards().map((c) => [c.id, c.title, c.column, c.description]),
    [[id, 'Fix the login', 'in-progress', '']],
  );
});

test('columns are found by name, and without one the card stays', (t) => {
  const { tracker, agent, file, cards } = start(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      columns: [
        { id: 'a', name: 'Ideas' },
        { id: 'b', name: 'Doing' },
        { id: 'c', name: 'Complete' },
      ],
      cards: [],
    }),
  );
  tracker.requested('Go', TEAM);
  agent('Explore')();
  tracker.asked();
  assert.equal(cards()[0].column, 'b');
  tracker.finishCard('All good');
  assert.deepEqual([cards()[0].column, cards()[0].work.summary], ['c', 'All good']);
});

test('a deleted card or a broken file does not stop the work', (t) => {
  const { tracker, agent, board, cards, info, file } = start(t);
  tracker.requested('Go', TEAM);
  const done = agent('Explore');
  board.delete(cards()[0].id);
  done();
  agent('writer')();
  agent('general-purpose');
  assert.deepEqual(cards(), [], 'it is not made again');
  assert.match(info.at(-1)!, /no longer on the board/);
  fs.writeFileSync(file, '{');
  tracker.requested('Next', TEAM);
  assert.match(tracker.startCard('Next'), /could not be changed.*Go on without it/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});

test('without the tools for the board, the card gets the plan the lead told the user', (t) => {
  const { tracker, agent, cards, now } = start(t);
  tracker.requested('Hi', TEAM);
  tracker.text('Hello! What should we look into?');
  tracker.turnEnded(false);
  tracker.requested('Okay, find dogs', TEAM);
  tracker.text('Let me look.');
  tracker.toolUsed();
  tracker.text('The plan: explore searches for dogs, then you approve, then we write about them.');
  tracker.turnEnded(false);
  assert.deepEqual(cards(), []);
  tracker.requested('Yes, go ahead.', TEAM);
  tracker.text('Starting.');
  tracker.toolUsed();
  // Copilot's name for it.
  agent('explore', 'Look for dogs');
  assert.deepEqual(now(), ['in-progress working 0']);
  assert.equal(cards()[0].title, 'Okay, find dogs');
  assert.match(cards()[0].work.plan, /^The plan: .* about them\.$/);
});

test('the lead can add cards for parts of big work', (t) => {
  const { tracker, cards } = start(t);
  assert.match(tracker.taskCard({ title: 'API', stage: 'todo' }), /not on the board/);
  tracker.requested('Big', TEAM);
  tracker.startCard('Big');
  const id = /card-\w+/.exec(tracker.taskCard({ title: 'API', stage: 'todo' }))![0];
  tracker.taskCard({ id, stage: 'done' });
  assert.deepEqual(
    cards().map((c) => [c.title, c.column, c.partOf]),
    [
      ['Big', 'in-progress', undefined],
      ['API', 'done', cards()[0].id],
    ],
  );
  assert.match(tracker.taskCard({ id: 'card-gone', stage: 'done' }), /did not work/);
});

test('a conversation puts the work of its team, or of a slash command, on the board', async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'track-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const steps = [{ id: 's1', kind: 'agents' as const, title: 'Search', instructions: '', members: [newMember('Explore')] }];
  process.env.HOME = path.join(folder, 'home');
  const places = { cwd: folder, configDir: path.join(folder, 'config') };
  const { file } = saveWorkflow(places, { source: 'project', workflow: { ...emptyWorkflow(), name: 'look', steps } });
  saveWorkflow(places, { source: 'project', workflow: { ...emptyWorkflow(), name: 'quiet', steps, track: false } });
  let chosen: string | undefined;
  const teams = new TeamChoice({ cwd: () => folder, configDir: () => places.configDir, recall: () => chosen, remember: () => {} });
  const { conversation } = fakeConversation();
  conversation.team = () => teams.current;
  conversation.workflow = (name) => teams.command(name);
  conversation.boardFolder = () => folder;
  const inside = (conversation as any).tracker as WorkTracker;
  const titles = () => {
    const board = new LocalBoard(folder).load() as Board;
    return board.cards.map((c) => c.title);
  };
  let n = 0;
  const agent = () => inside.tasks([{ id: `a${n}`, kind: 'agent', title: 'x', agentType: 'Explore', status: 'running', startedAt: n++, steps: [] }]);
  const next = () => (inside.finishCard('ok'), inside.turnEnded(false));

  await conversation.sendText('/quiet find cats');
  agent();
  assert.deepEqual(titles(), []);
  await conversation.sendText('/look find dogs');
  (agent(), next());
  chosen = file;
  await conversation.sendText('find birds');
  (agent(), next());
  assert.deepEqual(titles(), ['find dogs', 'find birds']);
  assert.match(teams.current!.brief, /start_card/);
});

test('a workflow from before there was a switch is tracked; one that says no is not', () => {
  const { track: _none, ...older } = emptyWorkflow();
  assert.equal(cleanWorkflow(older)!.track, true);
  assert.equal(cleanWorkflow({ ...older, track: false })!.track, false);
});

test('the plan is on the card, and approving it can be the first step', (t) => {
  const { tracker, agent, cards, now } = start(t);
  tracker.requested('Go', {
    name: '/x',
    steps: [
      { title: 'Approve the plan', agents: [] },
      { title: 'Do', agents: ['Explore'] },
    ],
  });
  tracker.startCard('Go', '1. Look\n2. Tell');
  tracker.asked();
  assert.deepEqual(now(), ['in-review waiting 0']);
  tracker.answered();
  agent('Explore');
  assert.deepEqual(now(), ['in-progress working 1']);
  assert.equal(cards()[0].work.plan, '1. Look\n2. Tell');
});

test('a saved workflow with older instructions is noticed, and saving brings them up to date', (t) => {
  const { folder } = start(t);
  process.env.HOME = path.join(folder, 'home');
  const places = { cwd: folder, configDir: path.join(folder, 'config') };
  const steps = [{ id: 's1', kind: 'agents' as const, title: 'Search', instructions: '', members: [newMember('Explore')] }];
  const workflow = { ...emptyWorkflow(), name: 'look', steps };
  const saved = saveWorkflow(places, { source: 'project', workflow });
  assert.equal(saved.outdated, undefined);
  assert.match(fs.readFileSync(saved.file, 'utf8'), /Make a plan before/);
  // As an older version wrote it: other text, with a checksum that fits.
  const old = fs.readFileSync(saved.file, 'utf8').replace(/^- Make a plan before.*\n/m, '');
  const sum = createHash('sha256')
    .update(old.replace(/^(<!-- antiphon-workflow )[0-9a-f]+$/m, '$1').trimEnd())
    .digest('hex')
    .slice(0, 12);
  fs.writeFileSync(saved.file, old.replace(/^(<!-- antiphon-workflow )[0-9a-f]+$/m, `$1${sum}`));
  const [found] = listWorkflows(places.cwd, places.configDir);
  assert.deepEqual([found.editedByHand, found.outdated], [false, true]);
  assert.equal(saveWorkflow(places, { file: found.file, source: 'project', workflow: found }).outdated, undefined);
});

test('a turn that failed keeps its failure in the run', (t) => {
  const { tracker, agent } = start(t);
  tracker.requested('Go', TEAM);
  agent('Explore')();
  tracker.turnEnded(false, 'You hit the limit', { kind: 'limit', resetsAt: 1798380000000 });
  assert.equal(tracker.run?.state, 'failed');
  assert.deepEqual(tracker.run?.failure, { kind: 'limit', resetsAt: 1798380000000 });
  assert.equal(tracker.run?.problem, 'You hit the limit');
});

test('a problem without a failure is an other failure', (t) => {
  const { tracker, agent } = start(t);
  tracker.requested('Go', TEAM);
  agent('Explore')();
  tracker.turnEnded(false, 'Something broke');
  assert.equal(tracker.run?.state, 'failed');
  assert.deepEqual(tracker.run?.failure, { kind: 'other' });
});

test('a turn that ends with an error fails the run once a background agent stops', async (t) => {
  const { tracker, agent } = start(t);
  tracker.requested('Go', TEAM);
  const done = agent('general-purpose', 'Step 4: check');
  tracker.turnEnded(false, 'You hit the limit', { kind: 'limit' });
  assert.equal(tracker.run?.state, 'working', 'the agent still works');
  done();
  await tick(15);
  assert.equal(tracker.run?.state, 'failed');
  assert.deepEqual(tracker.run?.failure, { kind: 'limit' });
});

test('an interrupted turn is suspended, not failed', (t) => {
  const { tracker, agent } = start(t);
  tracker.requested('Go', TEAM);
  agent('Explore')();
  tracker.turnEnded(true);
  assert.equal(tracker.run?.state, 'suspended');
  assert.equal(tracker.run?.failure, undefined);
});

test('the failure of an earlier turn does not fail the next one', async (t) => {
  const { tracker, agent } = start(t);
  tracker.requested('Go', TEAM);
  const done = agent('Explore');
  tracker.turnEnded(false, 'You hit the limit', { kind: 'limit' });
  assert.equal(tracker.run?.state, 'working', 'the agent still works');
  tracker.requested('Try again', TEAM);
  done();
  await tick(15);
  assert.equal(tracker.run?.state, 'working');
  assert.equal(tracker.run?.failure, undefined);
  agent('Explore')();
  tracker.turnEnded(false);
  assert.equal(tracker.run?.state, 'waiting');
  assert.equal(tracker.run?.failure, undefined);
});

test('resuming a failed run drops its failure', (t) => {
  const { tracker, agent } = start(t);
  tracker.requested('Go', TEAM);
  agent('Explore')();
  tracker.turnEnded(false, 'You hit the limit', { kind: 'limit' });
  assert.deepEqual(tracker.run?.failure, { kind: 'limit' });
  tracker.resume(tracker.run!);
  assert.equal(tracker.run?.state, 'working');
  assert.equal(tracker.run?.failure, undefined);
});

test('a usage limit wait is kept while the run works, and gone once it has failed, is suspended or done', (t) => {
  const { tracker, agent } = start(t);
  tracker.requested('Go', TEAM);
  agent('Explore')();
  tracker.limited(1798380000000);
  assert.equal(tracker.run?.limitUntil, 1798380000000);
  tracker.turnEnded(false, 'You hit the limit', { kind: 'limit' });
  assert.equal(tracker.run?.limitUntil, undefined);
  tracker.limited(1798380000000);
  assert.equal(tracker.run?.limitUntil, undefined, 'a failed run does not wait');
});

test('a suspended run does not wait for a limit', (t) => {
  const { tracker, agent } = start(t);
  tracker.requested('Go', TEAM);
  agent('Explore')();
  tracker.limited(1798380000000);
  tracker.turnEnded(true);
  assert.equal(tracker.run?.state, 'suspended');
  assert.equal(tracker.run?.limitUntil, undefined);
  tracker.limited(1798380000000);
  assert.equal(tracker.run?.limitUntil, undefined);
});
