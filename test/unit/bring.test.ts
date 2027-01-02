import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { Clash } from '@antiphon/core/runs/combine';
import { git, repository } from '../helpers/copies';

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join('');
/** What two copies that began together change, brought over one after the other. */
async function bringBoth(t: TestContext, change: { before?: (folder: string) => void; a(cwd: string): void; b(cwd: string): void; between?: (folder: string) => void }) {
  const r = repository(t);
  r.write(r.folder, 'long.txt', numbered(12));
  change.before?.(r.folder);
  git(r.repo, 'add', '-A');
  git(r.repo, 'commit', '-qm', 'y');
  const [a, b] = [await r.copies.make(r.folder, 'aaaaaaaa-x'), await r.copies.make(r.folder, 'bbbbbbbb-x')];
  change.a(a.cwd);
  change.b(b.cwd);
  await r.copies.bring(a.copy);
  change.between?.(r.folder);
  return { ...r, b, bring: () => r.copies.bring(b.copy), read: (file: string) => fs.readFileSync(path.join(r.folder, file), 'utf8') };
}
const edit = (cwd: string, file: string, from: string, to: string) => fs.writeFileSync(path.join(cwd, file), fs.readFileSync(path.join(cwd, file), 'utf8').replace(from, to));

// Most of the time goes to git, so they don't wait for each other.
describe('bring', { concurrency: 4 }, () => {
  test('changes near each other fit, if they are not at the same place', async (t) => {
    const { bring, read } = await bringBoth(t, { a: (d) => edit(d, 'long.txt', 'line 5\n', 'A\n'), b: (d) => edit(d, 'long.txt', 'line 7\n', 'B\n') });
    assert.equal((await bring()).files, 1);
    assert.equal(read('long.txt'), numbered(12).replace('line 5\n', 'A\n').replace('line 7\n', 'B\n'));
  });

  test('the same change in both counts once, and the rest still comes over', async (t) => {
    const { copies, bring, read } = await bringBoth(t, {
      a: (d) => edit(d, 'long.txt', 'line 6\n', 'fixed\n'),
      b: (d) => {
        edit(d, 'long.txt', 'line 6\n', 'fixed\n');
        fs.writeFileSync(path.join(d, 'new.txt'), 'new\n');
      },
    });
    const { copy, files } = await bring();
    assert.deepEqual([files, read('new.txt')], [1, 'new\n']);
    assert.equal((await copies.bring(copy)).files, 0, 'nothing is new since then');
  });

  test('a change follows a file that got another name, also if git does not know that yet', async (t) => {
    const { bring, read, folder } = await bringBoth(t, { a: (d) => fs.renameSync(path.join(d, 'long.txt'), path.join(d, 'guide.txt')), b: (d) => edit(d, 'long.txt', 'line 6\n', 'B\n') });
    await bring();
    assert.equal(read('guide.txt'), numbered(12).replace('line 6\n', 'B\n'));
    assert.equal(fs.existsSync(path.join(folder, 'long.txt')), false);
  });

  test('among blocks that look the same, the right one is changed', async (t) => {
    const block = (size: number) => `{\n  color: red,\n  size: ${size},\n  on: true,\n},\n`;
    const { bring, read } = await bringBoth(t, {
      before: (d) => fs.writeFileSync(path.join(d, 'list.txt'), block(1).repeat(6)),
      a: (d) => fs.writeFileSync(path.join(d, 'list.txt'), block(9).repeat(2) + block(1).repeat(6)),
      b: (d) => fs.writeFileSync(path.join(d, 'list.txt'), block(1).repeat(2) + block(7) + block(1).repeat(3)),
    });
    await bring();
    assert.equal(read('list.txt'), block(9).repeat(2) + block(1).repeat(2) + block(7) + block(1).repeat(3));
  });

  test('two that want different things at the same place change nothing', async (t) => {
    const { bring, read, folder } = await bringBoth(t, {
      a: (d) => {
        edit(d, 'long.txt', 'line 6\n', 'A\n');
        fs.rmSync(path.join(d, 'old.txt'));
        fs.writeFileSync(path.join(d, 'both.txt'), 'a\n');
      },
      b: (d) => {
        edit(d, 'long.txt', 'line 6\n', 'B\n');
        edit(d, 'old.txt', 'old', 'new');
        fs.writeFileSync(path.join(d, 'both.txt'), 'b\n');
        fs.writeFileSync(path.join(d, 'fits.txt'), 'b\n');
      },
    });
    await assert.rejects(bring(), (err: Error) => err instanceof Clash && assert.deepEqual([...err.files].sort(), ['app/both.txt', 'app/long.txt', 'app/old.txt']) === undefined);
    assert.equal(read('long.txt'), numbered(12).replace('line 6\n', 'A\n'));
    assert.deepEqual([read('both.txt'), fs.existsSync(path.join(folder, 'fits.txt')), fs.existsSync(path.join(folder, 'old.txt'))], ['a\n', false, false]);
  });

  test('what the user has not committed stays, and so does what they have staged', async (t) => {
    const { bring, read, repo, folder } = await bringBoth(t, {
      before: (d) => fs.writeFileSync(path.join(d, '.gitignore'), 'secret.txt\n'),
      a: () => {},
      b: (d) => {
        edit(d, 'long.txt', 'line 12\n', 'B\n');
        // Ignored in the project, but not in the copy any more.
        fs.writeFileSync(path.join(d, '.gitignore'), '');
        fs.writeFileSync(path.join(d, 'secret.txt'), 'theirs\n');
      },
      between: (d) => {
        edit(d, 'long.txt', 'line 1\n', 'mine, staged\n');
        git(d, 'add', 'long.txt');
        edit(d, 'long.txt', 'line 3\n', 'mine\n');
        fs.writeFileSync(path.join(d, 'secret.txt'), 'mine\n');
      },
    });
    const status = () => git(repo, 'status', '--porcelain');
    const before = status();
    await assert.rejects(bring(), /app\/secret\.txt/);
    assert.deepEqual([read('secret.txt'), status()], ['mine\n', before]);
    fs.rmSync(path.join(folder, 'secret.txt'));
    await bring();
    assert.equal(read('long.txt'), numbered(12).replace('line 1\n', 'mine, staged\n').replace('line 3\n', 'mine\n').replace('line 12\n', 'B\n'));
    assert.equal(git(repo, 'diff', '--cached', '--name-only').trim(), 'app/long.txt');
    assert.match(git(repo, 'diff', '--cached'), /\+mine, staged/);
    assert.doesNotMatch(git(repo, 'diff', '--cached'), /\+(mine|B)$/m);
  });

  test('two that are brought over at once wait for each other', async (t) => {
    const { folder, repo, write, copies } = repository(t);
    write(folder, 'long.txt', numbered(12));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'y');
    const all = await Promise.all(['aaaaaaaa-x', 'bbbbbbbb-x'].map(async (id) => copies.make(folder, id)));
    all.forEach(({ cwd }, i) => edit(cwd, 'long.txt', `line ${4 * i + 2}\n`, 'new\n'));
    await Promise.all(all.map(({ copy }) => copies.bring(copy)));
    assert.equal(fs.readFileSync(path.join(folder, 'long.txt'), 'utf8'), numbered(12).replace('line 2\n', 'new\n').replace('line 6\n', 'new\n'));
  });

  test('files of the user that git does not follow are not kept in git, and none is taken for a renamed one by mistake', async (t) => {
    const { repo, folder, bring, read } = await bringBoth(t, {
      a: () => {},
      b: (d) => {
        fs.writeFileSync(path.join(d, 'new.txt'), 'new\n');
        edit(d, 'long.txt', 'line 6\n', 'B\n');
      },
      between: (d) => {
        fs.rmSync(path.join(d, 'long.txt'));
        // Two thirds are the same.
        fs.writeFileSync(path.join(d, 'mine.txt'), numbered(8) + 'my own\n'.repeat(4));
        fs.writeFileSync(path.join(d, '.env'), 'KEY=secret\n');
        fs.writeFileSync(path.join(d, 'locked.txt'), 'x', { mode: 0 });
      },
    });
    await assert.rejects(bring(), /app\/long\.txt/);
    for (const file of ['mine.txt', '.env']) assert.throws(() => execFileSync('git', ['cat-file', '-e', git(folder, 'hash-object', file).trim()], { cwd: repo, stdio: 'ignore' }), file);
    git(repo, 'checkout', '--', 'app/long.txt');
    await bring();
    assert.equal(read('mine.txt'), numbered(8) + 'my own\n'.repeat(4));
    assert.equal(read('new.txt'), 'new\n');
  });

  test('files that git was told not to look at are combined too', async (t) => {
    for (const flag of ['--skip-worktree', '--assume-unchanged']) {
      const { repo, bring, read } = await bringBoth(t, {
        a: () => {},
        b: (d) => edit(d, 'long.txt', 'line 7\n', 'B\n'),
        between: (d) => {
          git(d, 'update-index', flag, 'long.txt');
          edit(d, 'long.txt', 'line 5\n', 'mine\n');
        },
      });
      const flags = () => git(repo, 'ls-files', '-v');
      const before = flags();
      await bring();
      assert.equal(read('long.txt'), numbered(12).replace('line 5\n', 'mine\n').replace('line 7\n', 'B\n'), flag);
      assert.equal(flags(), before);
    }
  });

  test('a sparse checkout stays one, also with files of the user outside of it', async (t) => {
    const { repo, bring, read } = await bringBoth(t, {
      before: (d) => {
        fs.mkdirSync(path.join(d, '../other'));
        fs.writeFileSync(path.join(d, '../other/big.txt'), 'big\n');
      },
      a: () => {},
      b: (d) => {
        fs.writeFileSync(path.join(d, 'new.txt'), 'new\n');
        fs.appendFileSync(path.join(d, '../other/big.txt'), 'more\n');
        fs.writeFileSync(path.join(d, '../other/new.txt'), 'new\n');
      },
      between: (d) => {
        git(d, 'sparse-checkout', 'set', 'app');
        fs.mkdirSync(path.join(d, '../other'), { recursive: true });
        fs.writeFileSync(path.join(d, '../other/mine.txt'), 'mine\n');
      },
    });
    // What isn't there can't be changed, and nothing is half done.
    await assert.rejects(bring());
    assert.deepEqual(
      [fs.existsSync(path.join(repo, 'app/new.txt')), fs.existsSync(path.join(repo, 'other/big.txt')), fs.readFileSync(path.join(repo, 'other/mine.txt'), 'utf8')],
      [false, false, 'mine\n'],
    );
    git(repo, 'sparse-checkout', 'disable');
    await bring();
    assert.deepEqual([read('new.txt'), read('../other/big.txt')], ['new\n', 'big\nmore\n']);
  });

  test('new files stay in their folder, also if the other side renamed it', async (t) => {
    const { bring, read } = await bringBoth(t, {
      before: (d) => {
        fs.mkdirSync(path.join(d, 'src'));
        for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(d, `src/${n}.txt`), n + numbered(9));
      },
      a: () => {},
      b: (d) => git(d, 'mv', 'src', 'lib'),
      between: (d) => fs.writeFileSync(path.join(d, 'src/mine.txt'), 'mine\n'),
    });
    await bring();
    assert.deepEqual([read('src/mine.txt'), read('lib/a.txt')], ['mine\n', 'a' + numbered(9)]);
  });

  test('an ignored folder or file in the way changes nothing', async (t) => {
    const { folder, bring, read } = await bringBoth(t, {
      before: (d) => fs.writeFileSync(path.join(d, '.gitignore'), 'build\ndata\n'),
      a: () => {},
      b: (d) => {
        fs.writeFileSync(path.join(d, '.gitignore'), '');
        fs.writeFileSync(path.join(d, 'a first.txt'), 'x\n');
        fs.writeFileSync(path.join(d, 'build'), 'a file\n');
        fs.mkdirSync(path.join(d, 'data'));
        fs.writeFileSync(path.join(d, 'data/x'), 'x\n');
      },
      between: (d) => {
        fs.mkdirSync(path.join(d, 'build'));
        fs.writeFileSync(path.join(d, 'build/out.js'), 'built\n');
      },
    });
    await assert.rejects(bring(), /app\/build\/out\.js/);
    fs.rmSync(path.join(folder, 'build'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'data'), 'mine\n');
    await assert.rejects(bring(), /places: app\/data\./);
    assert.deepEqual([fs.existsSync(path.join(folder, 'a first.txt')), read('.gitignore'), read('data')], [false, 'build\ndata\n', 'mine\n']);
  });

  test('a merge driver that keeps the version of the project does not hide the change', async (t) => {
    const { repo, bring } = await bringBoth(t, {
      before: (d) => fs.writeFileSync(path.join(d, '.gitattributes'), 'long.txt merge=ours\n'),
      a: (d) => edit(d, 'long.txt', 'line 1\n', 'A\n'),
      b: (d) => edit(d, 'long.txt', 'line 12\n', 'B\n'),
      between: (d) => git(d, 'config', 'merge.ours.driver', 'true'),
    });
    await assert.rejects(bring(), /merge driver that keeps its own version: app\/long\.txt/);
    git(repo, 'config', '--unset', 'merge.ours.driver');
  });

  test('links to folders, and those that lead nowhere, come over as links', async (t) => {
    const link = (d: string, file: string, to: string) => {
      fs.rmSync(path.join(d, file), { force: true });
      fs.symlinkSync(to, path.join(d, file));
    };
    const { bring, folder } = await bringBoth(t, {
      before: (d) => {
        fs.mkdirSync(path.join(d, 'one'));
        fs.writeFileSync(path.join(d, 'one/x'), 'x\n');
        for (const f of ['changed', 'gone']) link(d, f, 'one');
      },
      a: () => {},
      b: (d) => {
        link(d, 'changed', 'two');
        fs.rmSync(path.join(d, 'gone'));
        link(d, 'new', 'one');
      },
    });
    assert.equal((await bring()).files, 2, 'one that is gone and one like it count as moved');
    assert.deepEqual([fs.readlinkSync(path.join(folder, 'changed')), fs.readlinkSync(path.join(folder, 'new')), fs.existsSync(path.join(folder, 'gone'))], ['two', 'one', false]);
  });

  test('a change goes into the file that the user renamed, not into a backup that looks like it', async (t) => {
    const change = { a: () => {}, b: (d: string) => edit(d, 'long.txt', 'line 6\n', 'B\n') };
    const known = await bringBoth(t, {
      ...change,
      between: (d) => {
        fs.copyFileSync(path.join(d, 'long.txt'), path.join(d, 'long.txt.bak'));
        git(d, 'mv', 'long.txt', 'settings.txt');
        edit(d, 'settings.txt', 'line 12\n', 'mine\n');
      },
    });
    assert.deepEqual((await known.bring()).renamed, [['app/long.txt', 'app/settings.txt']]);
    assert.deepEqual([known.read('settings.txt'), known.read('long.txt.bak')], [numbered(12).replace('line 6\n', 'B\n').replace('line 12\n', 'mine\n'), numbered(12)]);
    // With two that fit, only the user can tell.
    const unknown = await bringBoth(t, {
      ...change,
      between: (d) => {
        fs.copyFileSync(path.join(d, 'long.txt'), path.join(d, 'long.txt.bak'));
        fs.renameSync(path.join(d, 'long.txt'), path.join(d, 'settings.txt'));
      },
    });
    await assert.rejects(unknown.bring(), /app\/long\.txt/);
    assert.deepEqual([unknown.read('settings.txt'), unknown.read('long.txt.bak')], [numbered(12), numbered(12)]);
  });

  test('an empty folder in the way, or a git repository in the copy, changes nothing', async (t) => {
    const { bring, b, folder } = await bringBoth(t, {
      a: () => {},
      b: (d) => {
        fs.writeFileSync(path.join(d, 'build'), 'a file\n');
        fs.writeFileSync(path.join(d, 'a first.txt'), 'x\n');
      },
      between: (d) => fs.mkdirSync(path.join(d, 'build/tmp/cache'), { recursive: true }),
    });
    await assert.rejects(bring(), /places: app\/build\/tmp\/cache\./);
    fs.rmSync(path.join(folder, 'build'), { recursive: true });
    const inner = path.join(b.cwd, 'inner');
    fs.mkdirSync(inner);
    fs.writeFileSync(path.join(inner, 'x'), 'x\n');
    git(inner, 'init', '-q');
    git(inner, 'add', '-A');
    git(inner, 'commit', '-qm', 'x');
    await assert.rejects(bring(), /app\/inner has a git repository of its own/);
    assert.deepEqual([fs.existsSync(path.join(folder, 'a first.txt')), fs.existsSync(path.join(folder, 'inner'))], [false, false]);
  });

  test('agents that are ignored by git do not stop the changes', async (t) => {
    const { copies, folder, repo, write } = repository(t);
    write(repo, '.gitignore', '.agents/\n.claude/\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'y');
    fs.mkdirSync(path.join(folder, '.agents/skills/tidy'), { recursive: true });
    write(folder, '.agents/skills/tidy/SKILL.md', 'tidy');
    const { copy, cwd } = await copies.make(folder, 'cccccccc-x');
    assert.deepEqual([...copy.placed].sort(), ['app/.agents/skills/tidy/SKILL.md', 'app/.claude/agents/qa.md']);
    write(cwd, 'new.txt', 'new\n');
    write(cwd, '.claude/agents/qa.md', 'changed in the copy');
    assert.equal((await copies.bring(copy)).files, 1);
    assert.equal(fs.readFileSync(path.join(folder, 'new.txt'), 'utf8'), 'new\n');
    assert.equal(fs.readFileSync(path.join(folder, '.claude/agents/qa.md'), 'utf8'), 'qa');
  });

  test('what was put into the copy is no change, also if the agent commits it', async (t) => {
    const { folder, copies } = repository(t);
    const { copy, cwd } = await copies.make(folder, 'aaaaaaaa-x');
    assert.deepEqual(copy.placed, ['app/.claude/agents/qa.md']);
    fs.writeFileSync(path.join(cwd, 'new.txt'), 'new\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'all of it');
    fs.writeFileSync(path.join(folder, '.claude/agents/qa.md'), 'mine');
    assert.equal((await copies.bring(copy)).files, 1);
    assert.equal(fs.readFileSync(path.join(folder, '.claude/agents/qa.md'), 'utf8'), 'mine');
  });

  test('a name can change only its case', async (t) => {
    const { bring, folder, read } = await bringBoth(t, {
      a: () => {},
      b: (d) => {
        git(d, 'mv', 'old.txt', 'OLD.txt');
        git(d, 'mv', 'long.txt', 'Long.txt');
        edit(d, 'Long.txt', 'line 6\n', 'B\n');
      },
      between: (d) => edit(d, 'long.txt', 'line 1\n', 'mine\n'),
    });
    await bring();
    assert.equal(read('Long.txt'), numbered(12).replace('line 1\n', 'mine\n').replace('line 6\n', 'B\n'));
    assert.deepEqual(
      fs.readdirSync(folder).filter((f) => /old/i.test(f)),
      ['OLD.txt'],
    );
  });
});

// These two change the PATH for all.

/** A git that does something else for one of its commands. */
function otherGit(t: TestContext, dir: string, command: string, script: string): void {
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do [ "$a" = ${command} ] && { ${script}; }; done\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const { PATH } = process.env;
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = [bin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].join(':');
}

test('with an older git, only files that the project did not change are taken over', async (t) => {
  const far = { a: (d: string) => edit(d, 'long.txt', 'line 1\n', 'A\n'), b: (d: string) => (edit(d, 'long.txt', 'line 12\n', 'B\n'), edit(d, 'old.txt', 'old', 'new')) };
  const { bring, b, read, dir } = await bringBoth(t, far);
  otherGit(t, dir, 'merge-tree', 'exit 129');
  await assert.rejects(bring(), /the project changed the same files, and only git 2\.38 or newer can put that together: app\/long\.txt\. Nothing was changed/);
  edit(b.cwd, 'long.txt', 'B\n', 'line 12\n');
  await bring();
  assert.deepEqual([read('old.txt'), read('long.txt')], ['new\n', numbered(12).replace('line 1\n', 'A\n')]);
});

test('if git stops in the middle, each file, link and folder gets back what it had', async (t) => {
  const { dir, folder, repo, bring, read } = await bringBoth(t, {
    before: (d) => {
      fs.writeFileSync(path.join(d, 'data'), 'data\n');
      fs.mkdirSync(path.join(d, 'deep/er'), { recursive: true });
      fs.writeFileSync(path.join(d, 'deep/er/x.txt'), 'x\n');
      fs.symlinkSync('deep', path.join(d, 'link'));
      fs.symlinkSync('nowhere', path.join(d, 'lost'));
    },
    a: () => {},
    b: (d) => {
      edit(d, 'long.txt', 'line 6\n', 'B\n');
      for (const f of ['old.txt', 'data', 'link', 'lost']) fs.rmSync(path.join(d, f));
      fs.rmSync(path.join(d, 'deep'), { recursive: true });
      fs.mkdirSync(path.join(d, 'data'));
      fs.writeFileSync(path.join(d, 'data/x'), 'x\n');
      fs.writeFileSync(path.join(d, 'new.txt'), 'new\n');
    },
    between: (d) => edit(d, 'long.txt', 'line 1\n', 'mine\n'),
  });
  const before = git(repo, 'status', '--porcelain');
  const broken = 'cd app; echo broken > long.txt; rm old.txt link lost data; rm -r deep; mkdir data; echo x > data/x; echo new > new.txt; echo "error: unable to write file app/y" >&2; exit 1';
  otherGit(t, dir, 'apply', `case " $* " in *" --check "*) ;; *) ${broken};; esac`);
  await assert.rejects(bring(), /unable to write file app\/y\. Nothing was changed/);
  assert.equal(read('long.txt'), numbered(12).replace('line 1\n', 'mine\n'));
  assert.deepEqual([read('old.txt'), read('data'), read('deep/er/x.txt')], ['old\n', 'data\n', 'x\n']);
  assert.deepEqual([fs.readlinkSync(path.join(folder, 'link')), fs.readlinkSync(path.join(folder, 'lost'))], ['deep', 'nowhere']);
  assert.deepEqual([fs.existsSync(path.join(folder, 'new.txt')), git(repo, 'status', '--porcelain')], [false, before]);
  assert.deepEqual(
    fs.readdirSync(path.join(dir, 'copies')).filter((f) => /\.(before|patch|index)$/.test(f)),
    [],
  );
});
