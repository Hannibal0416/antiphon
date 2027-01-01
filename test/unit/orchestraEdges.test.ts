import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { git } from '../helpers/copies';
import { job, jobs } from '../helpers/jobs';

// Jobs of a chat where something unusual happens, most of it found by reviews.

// Each one waits for git most of the time.
describe('jobs, unusual', { concurrency: 4 }, () => {
  test('an agent that is committed while a job works stays in the project', async (t) => {
    const j = jobs(t);
    await j.begin(job('Login'), job('Other'));
    const [one, two] = [await j.works('Login'), await j.works('Other')];
    assert.ok(fs.existsSync(path.join(one, '.claude/agents/qa.md')));
    j.write(j.folder, '.claude/agents/qa.md', 'qa, and more');
    git(j.repo, 'add', '-A');
    git(j.repo, 'commit', '-qm', 'agent');
    j.write(one, 'a.txt', 'ONE\ntwo\nthree\n');
    j.write(two, 'b.txt', 'x\n');
    await j.done('Login');
    await j.done('Other');
    assert.deepEqual([j.read('.claude/agents/qa.md'), j.read('a.txt'), j.read('b.txt')], ['qa, and more', 'ONE\ntwo\nthree\n', 'x\n']);
    assert.match(j.said[0].text, /2 files changed/);
  });

  test('nothing is combined while the lead is still in its turn', async (t) => {
    const j = jobs(t);
    await j.begin(job('Login'));
    const cwd = await j.works('Login');
    j.write(cwd, 'a.txt', 'ONE\ntwo\nthree\n');
    j.it.used = j.runOf('Login').id;
    await j.done('Login');
    assert.equal(j.said.length, 0);
    j.write(cwd, 'last.txt', 'x\n');
    j.it.used = '';
    await j.look();
    assert.equal(j.read('last.txt'), 'x\n');
  });

  test('of a picture that both changed, the version of the user stays, and it is named', async (t) => {
    const j = jobs(t);
    const bytes = (n: number) => Buffer.from([0, 255, n, n, n]);
    j.write(j.folder, 'i.bin', bytes(1));
    git(j.repo, 'add', 'app/i.bin');
    git(j.repo, 'commit', '-qm', 'picture');
    await j.begin(job('Login'));
    const cwd = await j.works('Login');
    j.write(cwd, 'i.bin', bytes(9));
    fs.rmSync(path.join(cwd, 'old.txt'));
    j.write(cwd, 'new.txt', 'x\n');
    j.write(j.folder, 'i.bin', bytes(7));
    j.write(j.folder, 'old.txt', 'old, changed by the user\n');
    await j.done('Login');
    assert.match(j.asked[0].next!.note, /These can't have marks[\s\S]*app\/i\.bin[\s\S]*The version of the user is there now and stays\. Yours was `git show [0-9a-f]+:<file>`/);
    await j.solved('Nothing to do.');
    assert.deepEqual([...fs.readFileSync(path.join(j.folder, 'i.bin'))], [...bytes(7)]);
    assert.deepEqual([j.read('old.txt'), j.read('new.txt')], ['old, changed by the user\n', 'x\n']);
    assert.match(j.said[0].text, /Two sides changed app\/(i\.bin|old\.txt), app\/(i\.bin|old\.txt), and only one version could stay/);
  });

  test('of a picture that two jobs changed, one version stays, and it is named', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('One'), job('Two'));
    for (const [title, n] of [
      ['One', 1],
      ['Two', 2],
    ] as const)
      j.write(await j.works(title), 'i.bin', Buffer.from([0, 255, n]));
    await j.done('One');
    await j.done('Two');
    assert.match(j.asked[0].next!.note, /Your version is there now\. The other one is `git show/);
    await j.solved();
    assert.match(j.said[0].text, /only one version could stay/);
    assert.equal(j.ran.length, 1, 'checked, as two sides met');
  });

  test('work that was pushed stays out also if the user had something uncommitted', async (t) => {
    const j = jobs(t);
    const far = path.join(j.dir, 'far.git');
    git(j.dir, 'init', '-q', '--bare', far);
    git(j.repo, 'remote', 'add', 'origin', far);
    j.write(j.folder, 'a.txt', 'one\nMINE\nthree\n');
    await j.begin(job('Ship'), job('Half'));
    const ship = await j.works('Ship');
    j.write(ship, 'ship.txt', 'x\n');
    git(ship, 'add', 'ship.txt');
    git(ship, 'commit', '-qm', 'ship');
    git(ship, 'push', '-q', 'origin', 'HEAD:refs/heads/ship');
    // It pushed only a part of its work.
    const half = await j.works('Half');
    j.write(half, 'half.txt', 'x\n');
    git(half, 'add', 'half.txt');
    git(half, 'commit', '-qm', 'half');
    git(half, 'push', '-q', 'origin', 'HEAD:refs/heads/half');
    j.write(half, 'old.txt', 'not pushed\n');
    await j.done('Ship');
    await j.done('Half');
    assert.equal(fs.existsSync(path.join(j.folder, 'ship.txt')), false);
    assert.deepEqual([j.read('old.txt'), j.read('a.txt')], ['not pushed\n', 'one\nMINE\nthree\n']);
    assert.match(j.said[0].text, /“Ship” is done and pushed to origin\/ship/);
  });

  test('when the window was closed, a job that waited still begins, and one that worked is named', async (t) => {
    const j = jobs(t);
    await j.begin(job('API'), job('Page', { waitsFor: ['API'] }));
    const api = await j.works('API');
    j.write(api, 'api.txt', 'x\n');
    for (const title of ['API', 'Page']) j.save({ ...j.runOf(title), state: 'suspended', cut: true });
    await j.look();
    await j.look();
    assert.deepEqual(
      j.said.map((s) => s.text),
      ['“API” stopped when VS Code was closed. Resume it on the Runs page. The result still goes into your project by itself then.'],
    );
    assert.match(j.orchestra.about(), /"API" \(\/fix\): stopped when VS Code was closed/);
    await j.done('API', { cut: undefined });
    await j.look();
    assert.deepEqual([j.asked.map((r) => r.job!.name), j.runOf('Page').state], [['Page'], 'working']);
  });

  test('a copy with marks can not be brought over by hand, and one that was ends the work on it', async (t) => {
    const j = jobs(t);
    await j.begin(job('First'), job('Second'));
    for (const title of ['First', 'Second']) j.write(await j.works(title), 'a.txt', `one\n${title}\nthree\n`);
    await j.begin(job('Next', { waitsFor: ['First'] }));
    await j.done('First');
    await j.done('Second');
    for (let i = 0; i < 3; i++) await j.solved();
    assert.doesNotMatch(j.said.at(-1)!.text, /Bring into project/);
    const main = () => j.store.read(j.asked[0].id)!;
    await assert.rejects(j.orchestra.beforeBring(main()), /git's marks are still in app\/a\.txt/);
    j.write(main().cwd!, 'a.txt', 'one\nboth\nthree\n');
    await j.orchestra.beforeBring(main());
    const before = main();
    const brought = await j.copies.bring(before.copy!);
    j.store.patch(before.id, { copy: brought.copy });
    await j.orchestra.broughtByHand(before, brought);
    await j.orchestra.settled();
    assert.equal(main().state, 'done');
    assert.equal(j.runOf('Next').job!.waits, undefined, 'what waited for it begins');
    assert.ok(j.runOf('First').copy!.brought && j.runOf('Second').copy!.brought);
    assert.equal(j.asked.length, 3);
  });
});
