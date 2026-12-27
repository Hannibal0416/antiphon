import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { WorkTracker, type TrackedTeam } from '@antiphon/core/board/workTracker';
import type { Run, RunFile } from '@antiphon/shared/runs/api';
import { changedSince, lookBefore, mergeFiles } from '@antiphon/core/runs/changes';
import { RunStore } from '@antiphon/core/runs/store';
import type { TaskInfo } from '@antiphon/shared/types';
import { tick } from '../helpers/conversation';

function project(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'changes-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file: string, text = file) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  return {
    root,
    write,
    remove: (file: string) => fs.rmSync(path.join(root, file)),
    git: (...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: root, encoding: 'utf8' }),
  };
}
const short = (files: RunFile[] = []) => files.map((f) => `${f.gone ? '-' : f.made ? '+' : '~'}${f.path}`).sort();

test('with git: what changed since then, but not what was changed before', async (t) => {
  const { root, write, remove, git } = project(t);
  git('init', '-q');
  write('.gitignore', '*.log\n');
  for (const f of ['app/same.ts', 'app/edit.ts', 'app/drop.ts', 'app/mine.ts', 'app/both.ts', 'top.ts']) write(f);
  git('add', '-A');
  git('commit', '-qm', 'x');
  write('app/mine.ts', 'my own change');
  write('app/both.ts', 'my own change');
  write('app/note.md', 'mine, not committed');
  write('app/draft.md', 'mine, not committed');
  const app = path.join(root, 'app');
  const before = (await lookBefore(app))!;
  const status = git('status', '--porcelain');
  assert.deepEqual(short(await changedSince(app, before)), []);
  assert.equal(git('status', '--porcelain'), status, 'it only looks');

  write('app/edit.ts', 'other text');
  write('app/both.ts', 'theirs, on top of mine');
  write('app/new ü.ts');
  write('app/debug.log');
  write('app/node_modules/x/index.js');
  write('.agents/antiphon/board.json');
  write('top.ts', 'other text');
  remove('app/drop.ts');
  remove('app/draft.md');
  const wanted = ['+new ü.ts', '-draft.md', '-drop.ts', `~${root}/top.ts`, '~both.ts', '~edit.ts'].sort();
  assert.deepEqual(short(await changedSince(app, before)), wanted);
  git('add', '-A', '--', 'app');
  git('commit', '-qm', 'also what an agent committed');
  assert.deepEqual(short(await changedSince(app, before)), wanted);
});

test('before the first commit, and without git', async (t) => {
  for (const withGit of [true, false]) {
    const { root, write, remove, git } = project(t);
    if (withGit) git('init', '-q');
    write('a.ts');
    write('b.ts');
    const before = (await lookBefore(root))!;
    assert.equal(!!before.base, withGit);
    write('a.ts', 'other text');
    write('src/c.ts');
    if (!withGit) write('dist/c.js');
    write('node_modules/x/index.js');
    remove('b.ts');
    if (!withGit) git('init', '-q'); // an agent did
    assert.deepEqual(short(await changedSince(root, before)), ['+src/c.ts', '-b.ts', '~a.ts'], `git: ${withGit}`);
  }
});

test('a folder with too many files is not followed, nor is the home folder', async (t) => {
  const { root, write } = project(t);
  for (let i = 0; i <= 2000; i++) write(`f${i}`, '');
  assert.equal(await lookBefore(root), undefined);
  assert.equal(await lookBefore(os.homedir()), undefined);
});

test('what was found is added to what is known', (t) => {
  const { root, write } = project(t);
  for (const f of ['a', 'b', '.env']) write(f);
  const known = [
    { path: 'a', made: true },
    { path: '.env', made: false },
    { path: 'try.py', made: true },
    { path: 'temp', made: true },
  ];
  const found = [
    { path: 'a', made: false },
    { path: 'b', made: false },
    { path: 'temp', made: false, gone: true },
    { path: 'c', made: false, gone: true },
  ];
  assert.deepEqual(short(mergeFiles(root, known, found)), ['+a', '-c', '~.env', '~b']);
});

const TEAM: TrackedTeam = { name: '/look', steps: [{ title: 'Search', agents: ['Explore'] }], offBoard: true };

test('a run lists the files that a command wrote, also after a break or once something else goes on', async (t) => {
  const { root, write } = project(t);
  const store = new RunStore(fs.mkdtempSync(path.join(os.tmpdir(), 'store-')));
  t.after(() => fs.rmSync((store as any).dir, { recursive: true }));
  const make = () =>
    new WorkTracker({
      board: () => undefined,
      folder: () => root,
      info: () => {},
      pause: 5,
      changes: { before: lookBefore, since: changedSince },
      save: (r) => store.save(r),
      late: (id, change) => store.patch(id, change),
    });
  let n = 0;
  const agent = (tracker: WorkTracker) => {
    const task: TaskInfo = { id: `t${n++}`, kind: 'agent', title: 'Go', agentType: 'Explore', status: 'running', startedAt: n, steps: [] };
    tracker.tasks([task]);
    return () => tracker.tasks([{ ...task, status: 'completed', endedAt: 9 }]);
  };
  const until = async (ok: (r: Run) => boolean) => {
    for (let i = 0; i < 200; i++, await tick(10)) {
      const r = store.list(root, () => true)[0];
      if (r && ok(r)) return r;
    }
    return assert.fail('nothing happened');
  };
  write('mine.ts');
  const first = make();
  first.requested('One', TEAM);
  agent(first);
  assert.ok((await until((r) => !!r.since)).since!.files['mine.ts']);
  write('one.ts');
  first.left(); // the conversation is left, and with it the run
  const stopped = await until((r) => !!r.allFiles);
  assert.deepEqual([stopped.state, stopped.since, short(stopped.files)], ['suspended', undefined, ['+one.ts']]);

  write('between.ts'); // by the user
  const second = make();
  second.resume(stopped);
  await until((r) => !!r.since);
  const done = agent(second);
  write('two.ts');
  done();
  second.finishCard('Done.');
  await until((r) => r.state === 'done' && r.files!.length === 2);
  write('three.ts'); // after it said so
  second.turnEnded(false);
  const over = await until((r) => r.files!.length === 3 && !r.since);
  assert.deepEqual(short(over.files), ['+one.ts', '+three.ts', '+two.ts']);

  // The window was closed in the middle of it, so nobody could look.
  store.save({ ...over, state: 'suspended', since: await lookBefore(root) });
  write('four.ts');
  const third = make();
  third.resume(store.read(over.id)!);
  third.end('suspended');
  assert.deepEqual(short((await until((r) => r.files!.length === 4)).files), ['+four.ts', '+one.ts', '+three.ts', '+two.ts']);
  store.delete(over.id);
  store.patch(over.id, { files: [] });
  assert.equal(store.read(over.id), undefined, 'one that was deleted does not come back');
});
