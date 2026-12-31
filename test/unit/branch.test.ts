import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Conversation } from '@antiphon/core/conversation';
import { ClaudeSession } from '@antiphon/core/agents/claude/claudeSession';
import { Copies, TOLD_NO_GIT, warnWithoutGit } from '@antiphon/core/runs/copies';
import { readBranch } from '@antiphon/core/branch';
import { BranchSign } from '@antiphon/core/panel/branch';
import type { GitPlace } from '@antiphon/shared/git';
import type { ListedRun } from '@antiphon/shared/runs/api';
import type { TaskInfo } from '@antiphon/shared/types';
import { otherApp, press } from '../helpers/app';
import { openHub } from '../helpers/hub';
import { openPanel } from '../helpers/panel';
import { TEMPLATES } from '../helpers/templates';
import { startWindow, steps, until } from '../helpers/window';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' });

function folder(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
  return repo;
}

test('branch: the place in git is known, also in a folder inside, behind a link, and in a worktree', async (t) => {
  const repo = folder(t);
  const place = async (dir: string) => (await readBranch(dir))?.place;
  assert.equal(await place(repo), undefined, 'no repository');
  git(repo, 'init', '-q', '-b', 'main');
  assert.deepEqual(await place(repo), { branch: 'main' }, 'before the first commit');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'x');
  assert.deepEqual(await place(path.join(repo, 'sub')), { branch: 'main' });
  const link = path.join(repo, '..', 'link');
  fs.symlinkSync(path.join(repo, 'sub'), link);
  assert.deepEqual(await place(link), { branch: 'main' }, 'a link does not make it a worktree');

  const other = path.join(repo, '..', 'other');
  git(repo, 'worktree', 'add', '-q', '-b', 'fix/login', other);
  assert.deepEqual(await place(other), { branch: 'fix/login', worktree: 'other' });
  git(other, 'checkout', '-q', '--detach');
  assert.deepEqual(await place(other), { commit: git(repo, 'rev-parse', '--short', 'HEAD').trim(), worktree: 'other' });
});

test('branch: it is told once, again after a switch, and never after the end', async (t) => {
  const app = otherApp(t);
  const repo = folder(t);
  git(repo, 'init', '-q', '-b', 'main');
  const told: (GitPlace | undefined)[] = [];
  const sign = new BranchSign((place) => told.push(place));
  await sign.look(repo);
  await sign.look(repo);
  assert.deepEqual(told, [{ branch: 'main' }]);
  assert.deepEqual(
    app.watched.map((w) => [w.folder, w.pattern]),
    [[path.join(repo, '.git'), 'HEAD']],
  );
  git(repo, 'checkout', '-q', '-b', 'next');
  app.watched[0].changed();
  await until(() => told.length === 2, 'the other branch');
  assert.deepEqual(told[1], { branch: 'next' });
  const late = sign.look(repo);
  sign.stop();
  await late;
  assert.equal(told.length, 2);
  assert.equal(app.watched[0].gone, true);
});

test('branch: the page shows it, and nothing without git', (t) => {
  const p = openPanel();
  t.after(() => p.close());
  assert.equal(p.$('#branch').hidden, true);
  p.post({ type: 'branch', place: { branch: 'main' } });
  assert.deepEqual([p.$('#branch').hidden, p.text('#branchName')], [false, 'main']);
  p.post({ type: 'branch', place: { commit: 'abc1234', worktree: 'antiphon-1a2b' } });
  assert.equal(p.text('#branchName'), 'abc1234 · worktree antiphon-1a2b');
  assert.match(p.$('#branch').title, /on no branch, in the worktree antiphon-1a2b/);
  p.post({ type: 'branch' });
  assert.equal(p.$('#branch').hidden, true);
  assert.deepEqual(p.errors, []);
});

test('branch: a chat says where it works once its page is open', async (t) => {
  const { pages, project } = startWindow(t);
  git(project, 'init', '-q', '-b', 'main');
  const page = pages[0].look();
  await until(() => page.of('branch').length, 'the branch');
  assert.deepEqual(page.of('branch').at(-1)!.place, { branch: 'main' });
});

test('worktrees: while they are off, work that would get a copy is done in the project folder', async (t) => {
  const { hubView, project, app } = startWindow(t, { settings: { worktrees: false } });
  const hub = hubView();
  await hub.ask('workflows.save', { source: 'project', workflow: { ...structuredClone(TEMPLATES.find((x) => x.title === 'Build and review')!.workflow), name: 'look' } });
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'x');
  assert.deepEqual(await hub.ask('runs.places'), { copy: false, noWorktrees: true, last: 'project' });
  const tool = { toolCallId: 't1', title: 'Edit a.txt', kind: 'edit', rawInput: { path: 'a.txt' }, write: ['a.txt', 'made'] };
  app.answers = [press('Allow')];
  await hub.ask('runs.start', { workflow: 'look', request: steps({ tool }), where: 'copy' });
  await until(() => fs.existsSync(path.join(project, 'a.txt')), 'the file in the project');
  let [run] = (await hub.ask('runs.list')) as ListedRun[];
  for (const end = Date.now() + 8000; !run.from && Date.now() < end; [run] = (await hub.ask('runs.list')) as ListedRun[]) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([run.background, run.copy, run.from], ['project', undefined, { branch: 'main' }]);
  assert.equal(git(project, 'worktree', 'list').trim().split('\n').length, 1);
});

for (const worktrees of [true, false])
  test(`worktrees: a run that starts by itself ${worktrees ? 'may edit its copy' : 'asks before it edits the project'}`, async (t) => {
    // The user's own mode is the other one each time, and must not count for it.
    const { hubView, project, app } = startWindow(t, { settings: { worktrees, schedules: true, permissionMode: worktrees ? 'ask' : 'acceptEdits' } });
    const hub = hubView();
    await hub.ask('workflows.save', { source: 'project', workflow: { ...structuredClone(TEMPLATES.find((x) => x.title === 'Build and review')!.workflow), name: 'look' } });
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'add', '-A');
    git(project, 'commit', '-qm', 'x');
    const modes: string[] = [];
    const real = Conversation.prototype.setPermissionMode;
    t.mock.method(Conversation.prototype, 'setPermissionMode', function (this: Conversation, mode: Parameters<typeof real>[0]) {
      modes.push(mode);
      return real.call(this, mode);
    });
    const tool = { toolCallId: 't1', title: 'Edit a.txt', kind: 'edit', rawInput: { path: 'a.txt' }, locations: [{ path: 'a.txt' }], write: ['a.txt', 'made'] };
    const what = { kind: 'workflow', workflow: 'look', request: steps({ tool }) };
    const id = await hub.ask('schedules.save', { settings: { name: 'x', what, when: { kind: 'hours', every: 6 }, toRemote: false, cap: 5, on: true } });
    await hub.ask('schedules.runNow', { id });
    await until(() => modes.length, 'the run');
    assert.deepEqual(modes, [worktrees ? 'acceptEdits' : 'ask']);
    const run = async () => ((await hub.ask('runs.list')) as ListedRun[])[0];
    let now = await run();
    for (const end = Date.now() + 8000; !now.from && Date.now() < end; now = await run()) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual([now.from, !!now.copy], [{ branch: 'main' }, worktrees]);
    // What it really does, as the mode could also come too late.
    const made = () => fs.existsSync(path.join(now.cwd ?? project, 'a.txt'));
    const asked = () => app.shown().some((x) => /wants to edit a\.txt/.test(x));
    await until(() => made() || asked(), 'the edit, or the question about it');
    assert.deepEqual([made(), asked()], [worktrees, !worktrees]);
  });

test('branch: a subagent of Claude with a worktree of its own says so while it works, and others say nothing', async (t) => {
  const repo = folder(t);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'x');
  const own = path.join(repo, '.claude/worktrees/agent-a');
  git(repo, 'worktree', 'add', '-q', '-b', 'worktree-agent-a', own);
  const s = new ClaudeSession({ cwd: repo, permissionMode: 'ask', claudePath: '', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined }) as any;
  let tasks: TaskInfo[] = [];
  s.on('tasks', (l: TaskInfo[]) => (tasks = l));
  const start = (id: string) => s.taskList.handle({ type: 'system', subtype: 'task_started', task_id: id, task_type: 'local_agent', description: id });
  const hook = (id: string, cwd: string, hook_event_name = 'SubagentStart') => s.whereItWorks({ hook_event_name, agent_id: id, cwd });
  const places = () => (s.taskList.flush(), Object.fromEntries(tasks.map((x) => [x.id, x.place])));
  // The two come on different ways, so either can be first.
  await hook('a', own);
  start('a');
  start('b');
  start('c');
  await hook('b', repo);
  await hook('c', path.join(repo, 'sub'));
  assert.deepEqual(places(), { a: { branch: 'worktree-agent-a', worktree: 'agent-a' }, b: undefined, c: undefined });
  git(own, 'checkout', '-q', '-b', 'better');
  await hook('a', own, 'SubagentStop');
  assert.deepEqual(places().a, { branch: 'better', worktree: 'agent-a' });
});

test('branch: the agent map shows the worktree of a subagent', (t) => {
  const p = openPanel();
  t.after(() => p.close());
  const task = { kind: 'agent' as const, status: 'running' as const, startedAt: Date.now(), steps: [] };
  p.post({
    type: 'tasks',
    tasks: [
      { ...task, id: 'a', title: 'A', place: { branch: 'better', worktree: 'agent-a' } },
      { ...task, id: 'b', title: 'B' },
    ],
  });
  p.click('#agents');
  assert.match(p.text('#mapBody [data-key=a]'), /own worktree · Working/);
  assert.doesNotMatch(p.text('#mapBody [data-key=b]'), /worktree/);
  p.click('#mapBody [data-key=a]');
  assert.equal(p.text('.agentPlace'), 'Works on better · worktree agent-a');
  assert.deepEqual(p.errors, []);
});

test('branch: a run says where it began, and older ones only what they know', async (t) => {
  const base = { workflow: '/look', steps: [], at: -1, state: 'done', request: 'x', agent: 'claude', folder: '/p', agents: [], started: 1, updated: 2, ended: 2, thisProject: true };
  const copy = { root: '/copies/shop-1a2b', repo: '/p', base: 'x', placed: [] };
  const runs = [
    { ...base, id: 'a', title: 'A', copy, from: { branch: 'main' } },
    { ...base, id: 'b', title: 'B', from: { branch: 'next', worktree: 'other' } },
    { ...base, id: 'c', title: 'C', copy },
    { ...base, id: 'd', title: 'D' },
  ];
  const p = await openHub('runs', { 'runs.list': () => runs as never, 'accounts.signedIn': () => [], 'preferences.read': () => ({ look: 'map' }) as never });
  t.after(() => p.close());
  await p.settle(10);
  const about = async (title: string) => {
    p.all('.main .template, .list button, button')
      .find((b) => b.querySelector?.('strong')?.textContent === title)!
      .click();
    await p.settle(10);
    return p.document.body.textContent as string;
  };
  assert.match(await about('A'), /from main · worktree shop-1a2b/);
  assert.match(await about('B'), /started on next · worktree other/);
  assert.match(await about('C'), /· worktree shop-1a2b/);
  assert.doesNotMatch(await about('D'), /worktree|started on/);
});

test('worktrees: a project without a commit is told once that its workflows get no copies', async (t) => {
  const { app, kept } = startWindow(t, { toldNoGit: false });
  const asked = () => app.asked.filter((a) => 'text' in a && /no git repository with a commit/.test(String(a.text)));
  app.answers = [press('Use the Project Folder')];
  await until(() => app.did.length, 'the answer is saved');
  assert.deepEqual(app.did, [['saveSetting', 'worktrees', false]]);
  assert.equal(asked().length, 1);
  assert.equal(kept.project.kept.get(TOLD_NO_GIT), true);
});

test('worktrees: nobody is told with a commit, or with worktrees off, or twice', async (t) => {
  const repo = folder(t);
  const copies = new Copies(path.join(repo, '..', 'copies'));
  const kept = new Map<string, unknown>();
  const memory = { recall: <T>(key: string) => kept.get(key) as T | undefined, remember: (key: string, value: unknown) => void kept.set(key, value) };
  const off = otherApp(t, { antiphon: { worktrees: false } });
  await warnWithoutGit(repo, copies, memory);
  assert.deepEqual([off.asked.length, kept.size], [0, 0]);
  const app = otherApp(t);
  git(repo, 'init', '-q', '-b', 'main');
  await assert.rejects(copies.make(repo, '12345678-x'), /no git repository with a commit.*Use git worktrees/, 'also before the first commit');
  await warnWithoutGit(repo, copies, memory);
  await warnWithoutGit(repo, copies, memory);
  assert.equal(app.asked.length, 1);
  assert.deepEqual(app.did, [], 'without an answer nothing changes');
  kept.clear();
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'x');
  await warnWithoutGit(repo, copies, memory);
  assert.equal(app.asked.length, 1);
});
