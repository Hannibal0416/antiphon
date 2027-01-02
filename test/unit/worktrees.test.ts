import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Copies } from '@antiphon/core/runs/copies';
import { BothChanged, mergeBack, notCommitted } from '@antiphon/core/editor/mergeBack';
import { changesIn, LIMITS, parentOf, worktreesOf } from '@antiphon/core/editor/worktrees';

// What is different in a git worktree, with real repositories.

function repo(t: TestContext, { empty = false, branch = 'main' } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trees-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'my shop');
  fs.mkdirSync(root);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.c', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const put = (cwd: string, file: string, text: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
  };
  const commit = (cwd: string) => {
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'x');
  };
  git(root, 'init', '-q', '-b', branch);
  if (!empty) {
    put(root, 'a.txt', 'one\ntwo\n');
    put(root, 'old file.txt', 'old\n');
    put(root, '.gitignore', 'ignored\n');
    commit(root);
  }
  const tree = (name: string, ...args: string[]) => {
    const at = path.join(dir, name);
    git(root, 'worktree', 'add', '-q', ...args, at);
    return at;
  };
  return { dir, root, git, put, commit, tree };
}

type Files = Awaited<ReturnType<typeof changesIn>>['files'];
const brief = (files: Files) =>
  files.map(
    (f) => `${f.isNew ? 'new ' : f.isGone ? 'gone ' : ''}${f.shown}: ${f.rows.filter((r) => r.kind !== 'same').map((r) => `${{ added: '+', gone: '-', gap: '…', same: '' }[r.kind]}${r.text}`)}`,
  );

test('worktrees: what is committed, what isn’t, new files and deleted ones, since it split off', async (t) => {
  const r = repo(t);
  const at = r.tree('a copy', '-b', 'feature/x');
  r.put(at, 'a.txt', 'one\n2\n');
  r.commit(at);
  r.put(at, 'ä new/b*.txt', 'b\n');
  r.put(at, 'ignored', 'x');
  fs.rmSync(path.join(at, 'old file.txt'));
  // What came into the main branch since is not part of it.
  r.put(r.root, 'later.txt', 'x');
  r.commit(r.root);
  const { from, files, more } = await changesIn(at);
  assert.deepEqual([from, more], [{ branch: 'main' }, 0]);
  assert.deepEqual(brief(files).sort(), ['a.txt: -two,+2', 'gone old file.txt: -old', 'new ä new/b*.txt: +b']);
  assert.ok(files.every((f) => path.dirname(f.file).startsWith(at)));
  assert.equal(r.git(at, 'status', '--porcelain', '-uno'), 'D "old file.txt"', 'nothing was changed by looking');
});

test('worktrees: the list has the one of the project first, and none that is gone', async (t) => {
  const r = repo(t);
  const one = r.tree('one', '-b', 'one');
  const two = r.tree('two', '--detach');
  fs.rmSync(r.tree('three', '-b', 'three'), { recursive: true });
  const commit = r.git(two, 'rev-parse', 'HEAD').slice(0, 7);
  assert.deepEqual(await worktreesOf(r.root), [
    { root: r.root, isProject: true, branch: 'main' },
    { root: one, branch: 'one' },
    { root: two, commit },
  ]);
  fs.mkdirSync(path.join(one, 'apps'));
  assert.deepEqual((await worktreesOf(path.join(one, 'apps')))![0], { root: one, isProject: true, branch: 'one' });
  assert.equal(await worktreesOf(r.dir), undefined);
});

test('worktrees: a copy without a branch, and the main branch itself, which shows only what isn’t committed', async (t) => {
  const r = repo(t);
  const at = r.tree('copy', '--detach');
  r.put(at, 'b.txt', 'b\n');
  r.commit(at);
  const copy = await changesIn(at);
  assert.deepEqual([copy.from, brief(copy.files)], [{ branch: 'main' }, ['new b.txt: +b']]);
  r.put(r.root, 'c.txt', 'c\n');
  r.commit(r.root);
  r.put(r.root, 'd.txt', 'd\n');
  const own = await changesIn(r.root);
  assert.deepEqual([own.from, brief(own.files)], ['commit', ['new d.txt: +d']]);
});

test('worktrees: the newer main branch counts, and one with another name is found', async (t) => {
  const r = repo(t, { branch: 'trunk' });
  const server = path.join(r.dir, 'server.git');
  r.git(r.dir, 'clone', '-q', '--bare', r.root, server);
  const mine = path.join(r.dir, 'mine');
  r.git(r.dir, 'clone', '-q', server, mine);
  // Others went on, and the user's own branch stayed behind.
  r.put(r.root, 'theirs.txt', 'x\n');
  r.commit(r.root);
  r.git(r.root, 'push', '-q', server, 'trunk');
  r.git(mine, 'fetch', '-q');
  r.git(mine, 'switch', '-q', '-c', 'work', 'origin/trunk');
  r.put(mine, 'mine.txt', 'y\n');
  r.commit(mine);
  const { from, files } = await changesIn(mine);
  assert.deepEqual([from, brief(files)], [{ branch: 'trunk' }, ['new mine.txt: +y']]);
  // Without a server, it is the branch of the first folder.
  const at = r.tree('other', '-b', 'other');
  r.put(at, 'z.txt', 'z\n');
  r.commit(at);
  const other = await changesIn(at);
  assert.deepEqual([other.from, brief(other.files)], [{ branch: 'trunk' }, ['new z.txt: +z']]);
});

test('worktrees: without a commit, every file is new', async (t) => {
  const r = repo(t, { empty: true });
  r.put(r.root, 'a.txt', 'a\n');
  const { from, files } = await changesIn(r.root);
  assert.deepEqual([from, brief(files)], ['nothing', ['new a.txt: +a']]);
  assert.deepEqual((await worktreesOf(r.root))!.length, 1);
});

test('worktrees: a link never shows what it leads to, and what is no text says so', async (t) => {
  const r = repo(t);
  r.put(r.root, 'sub/secret.txt', 'harmless\n');
  r.commit(r.root);
  r.put(r.dir, 'elsewhere/secret.txt', 'SECRET\n');
  fs.symlinkSync('../elsewhere/secret.txt', path.join(r.root, 'link'));
  fs.rmSync(path.join(r.root, 'sub'), { recursive: true });
  fs.symlinkSync('../elsewhere', path.join(r.root, 'sub'));
  r.put(r.root, 'picture', Buffer.from([0, 1, 255]));
  const { files } = await changesIn(r.root);
  assert.doesNotMatch(JSON.stringify(files), /SECRET/);
  assert.deepEqual(brief(files), ['new link: +../elsewhere/secret.txt', 'new picture: …It can’t be shown as text.', 'new sub: +../elsewhere', 'gone sub/secret.txt: -harmless']);
});

test('worktrees: a program that the settings of the repository name isn’t started', async (t) => {
  const r = repo(t);
  const ran = path.join(r.dir, 'ran');
  r.put(r.dir, 'spy', `#!/bin/sh\ntouch '${ran}'\n`);
  fs.chmodSync(path.join(r.dir, 'spy'), 0o755);
  r.git(r.root, 'config', 'core.fsmonitor', path.join(r.dir, 'spy'));
  r.git(r.root, 'config', 'diff.external', path.join(r.dir, 'spy'));
  r.put(r.root, 'a.txt', 'x\n');
  fs.rmSync(ran, { force: true });
  await worktreesOf(r.root);
  assert.equal((await changesIn(r.root)).files.length, 1);
  assert.ok(!fs.existsSync(ran));
});

test('worktrees: with very much, it says what is left out, and a second look only reads what changed', async (t) => {
  const r = repo(t);
  for (const n of [1, 2, 3, 4]) r.put(r.root, `n${n}.txt`, 'x\n'.repeat(n === 2 ? 50 : 2));
  const known = new Map();
  const { files, more } = await changesIn(r.root, { known, limits: { ...LIMITS, files: 3, rows: 10 } });
  assert.equal(more, 1);
  assert.deepEqual(
    files.map((f) => [f.rows.length, f.count]),
    [
      [2, undefined],
      [1, { added: 50, gone: 0 }],
      [2, undefined],
    ],
  );
  r.put(r.root, 'n1.txt', 'changed\n');
  const again = await changesIn(r.root, { known, limits: { ...LIMITS, files: 3, rows: 10 } });
  assert.equal(again.files[2], files[2]);
  assert.deepEqual(brief(again.files)[0], 'new n1.txt: +changed');
});

test('worktrees: each run of a workflow has its own changes, without what the user had not committed', async (t) => {
  const r = repo(t);
  // The user is in the middle of something, on a branch of their own.
  r.git(r.root, 'switch', '-q', '-c', 'mine');
  r.put(r.root, 'committed.txt', 'x\n');
  r.commit(r.root);
  r.put(r.root, 'a.txt', 'one\nmine\n');
  r.put(r.root, '.claude/agents/me.md', 'x');
  const copies = new Copies(path.join(r.dir, 'copies'));
  const [one, two] = [await copies.make(r.root, 'aaaaaaaa', []), await copies.make(r.root, 'bbbbbbbb')];
  r.put(one.cwd, 'one.txt', '1\n');
  r.commit(one.cwd);
  r.put(two.cwd, 'two.txt', '2\n');
  const run = (copy: typeof one.copy) => ({ id: 'r', workflow: '/fix', title: 'The cart', state: 'done' as const, live: undefined, from: { branch: 'mine' }, copy });
  const seen = async (copy: typeof one.copy) => {
    const { from, files } = await changesIn(copy.root, { run: run(copy) });
    return [from, brief(files).filter((f) => !/me\.md/.test(f))];
  };
  assert.deepEqual(await seen(one.copy), ['run', ['new one.txt: +1']]);
  assert.deepEqual(await seen(two.copy), ['run', ['new two.txt: +2']]);
  assert.ok((await changesIn(two.copy.root, { run: run(two.copy) })).files.every((f) => f.shown !== '.claude/agents/me.md'));
  const trees = await worktreesOf(r.root, [run(two.copy)]);
  assert.deepEqual(trees!.map((x) => x.run?.title).sort(), ['The cart', undefined, undefined]);
  // Once they are in the project, all that the copy has is shown, and not nothing.
  const brought = { ...two.copy, base: await copies.treeOf(two.copy), brought: 1 };
  assert.deepEqual((await changesIn(brought.root, { run: run(brought) })).from, { branch: 'mine' });
});

test('worktrees: the branch that one came from is found, also if it is not the main one', async (t) => {
  const r = repo(t);
  r.git(r.root, 'switch', '-q', '-c', 'develop');
  r.put(r.root, 'develop.txt', 'x\n');
  r.commit(r.root);
  const named = path.join(r.dir, 'named');
  r.git(r.root, 'worktree', 'add', '-q', '-b', 'named', named, 'develop');
  const plain = r.tree('plain', '-b', 'plain');
  const free = r.tree('free', '--detach');
  for (const at of [named, plain, free]) {
    r.put(at, 'new.txt', 'x\n');
    r.commit(at);
  }
  // One that was made from it is not where it came from.
  r.git(plain, 'branch', 'child');
  for (const at of [named, plain, free]) {
    assert.equal(await parentOf(at), 'develop', at);
    assert.deepEqual(brief((await changesIn(at)).files), ['new new.txt: +x']);
  }
  assert.equal(await parentOf(r.root), 'main');
  r.git(r.root, 'switch', '-q', 'main');
  assert.equal(await parentOf(r.root), undefined);
});

test('merging back: what is not committed is committed first, and the open files of the branch follow', async (t) => {
  const r = repo(t);
  const at = r.tree('w', '-b', 'work');
  for (const [k, v] of [
    ['user.name', 'a'],
    ['user.email', 'a@b.c'],
  ])
    r.git(r.root, 'config', k, v);
  r.put(at, 'a.txt', 'one\n2\n');
  r.put(at, 'new.txt', 'n\n');
  r.put(at, '.claude/agents/put.md', 'x');
  r.put(r.root, 'old file.txt', 'the user works on this\n');
  const placed = ['.claude/agents/put.md'];
  assert.deepEqual((await notCommitted(at, placed)).sort(), ['a.txt', 'new.txt']);
  await mergeBack({ root: at, into: 'main', message: 'The cart', placed });
  assert.equal(fs.readFileSync(path.join(r.root, 'a.txt'), 'utf8'), 'one\n2\n');
  assert.equal(r.git(r.root, 'status', '--porcelain'), 'M "old file.txt"');
  assert.equal(r.git(r.root, 'log', '-1', '--format=%s'), 'The cart');
  assert.ok(!r.git(r.root, 'ls-files').includes('put.md'));
  assert.deepEqual((await mergeBack({ root: at, into: 'main', message: 'x', placed })).wasThere, true);
});

test('merging back: into a branch that is open nowhere, from a commit without a branch', async (t) => {
  const r = repo(t);
  for (const [k, v] of [
    ['user.name', 'a'],
    ['user.email', 'a@b.c'],
  ])
    r.git(r.root, 'config', k, v);
  const at = r.tree('w', '--detach');
  r.git(r.root, 'branch', 'develop');
  r.put(r.root, 'main.txt', 'x\n');
  r.commit(r.root);
  r.git(r.root, 'branch', '-f', 'develop');
  const before = r.git(r.root, 'rev-parse', 'main');
  r.put(at, 'new.txt', 'n\n');
  await mergeBack({ root: at, into: 'develop', message: 'x' });
  assert.deepEqual(r.git(r.root, 'ls-tree', '--name-only', 'develop').split('\n'), ['.gitignore', 'a.txt', 'main.txt', 'new.txt', 'old file.txt']);
  assert.equal(r.git(r.root, 'rev-list', '--parents', '-1', 'develop').split(' ').length, 3);
  assert.equal(r.git(r.root, 'rev-parse', 'main'), before);
});

test('merging back: with a conflict, files of the user in the way, or a hook that refuses, the branch stays as it was', async (t) => {
  const r = repo(t);
  for (const [k, v] of [
    ['user.name', 'a'],
    ['user.email', 'a@b.c'],
  ])
    r.git(r.root, 'config', k, v);
  const at = r.tree('w', '-b', 'work');
  r.put(at, 'a.txt', 'one\ntheirs\n');
  const state = () => [r.git(r.root, 'rev-parse', 'main'), r.git(r.root, 'status', '--porcelain'), fs.readFileSync(path.join(r.root, 'a.txt'), 'utf8')];
  r.put(r.root, 'a.txt', 'one\nnot saved yet\n');
  let before = state();
  await assert.rejects(mergeBack({ root: at, into: 'main', message: 'x' }), /a\.txt/);
  assert.deepEqual(state(), before);
  r.commit(r.root);
  before = state();
  await assert.rejects(mergeBack({ root: at, into: 'main', message: 'x' }), /same places in a\.txt\. main is as it was/);
  assert.deepEqual(state(), before);
  r.git(at, 'reset', '-q', '--hard', 'HEAD~1');
  r.put(at, 'b.txt', 'b\n');
  r.put(r.root, '.git/hooks/commit-msg', '#!/bin/sh\necho "no such words" >&2\nexit 1\n');
  fs.chmodSync(path.join(r.root, '.git/hooks/commit-msg'), 0o755);
  await assert.rejects(mergeBack({ root: at, into: 'main', message: 'x' }), /no such words/);
  assert.deepEqual(state(), before);
  await assert.rejects(mergeBack({ root: at, into: 'none', message: 'x' }), /no branch none/);
});

test('merging back: after a conflict was solved in the worktree, only the work of the run is shown, and it merges', async (t) => {
  const r = repo(t);
  for (const [k, v] of [
    ['user.name', 'a'],
    ['user.email', 'a@b.c'],
  ])
    r.git(r.root, 'config', k, v);
  const { copy } = await new Copies(path.join(r.dir, 'copies')).make(r.root, 'aaaaaaaa');
  const run = { id: 'r', workflow: '/fix', title: 'x', state: 'done' as const, live: undefined, from: { branch: 'main' }, copy };
  const at = copy.root;
  r.put(at, 'a.txt', 'one\nits own\n');
  r.put(r.root, 'a.txt', 'one\nof the user\n');
  r.put(r.root, 'other.txt', 'x\n');
  r.commit(r.root);
  await assert.rejects(mergeBack({ root: at, into: 'main', message: 'x' }), (err) => err instanceof BothChanged && err.files.join() === 'a.txt');
  const seen = async () => brief((await changesIn(at, { run })).files);
  assert.deepEqual(await seen(), ['a.txt: -two,+its own']);
  assert.throws(() => r.git(at, 'merge', 'main'));
  // In the middle of it, and after it.
  assert.deepEqual(
    (await changesIn(at, { run })).files.map((f) => f.shown),
    ['a.txt'],
  );
  await assert.rejects(mergeBack({ root: at, into: 'main', message: 'x' }), /isn’t finished in the worktree/);
  r.put(at, 'a.txt', 'one\nof the user\nits own\n');
  r.commit(at);
  assert.deepEqual(await seen(), ['a.txt: +its own']);
  await mergeBack({ root: at, into: 'main', message: 'x' });
  assert.equal(fs.readFileSync(path.join(r.root, 'a.txt'), 'utf8'), 'one\nof the user\nits own\n');
});
