import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { git } from '../helpers/copies';
import { job, jobs } from '../helpers/jobs';

// Jobs that a chat handed over, and what becomes of their results.

// Each one waits for git most of the time.
describe('jobs that wait', { concurrency: 4 }, () => {
  test('one that needs another begins once that is in the project, with its files', async (t) => {
    const j = jobs(t);
    j.write(j.folder, 'old.txt', 'old, and not committed\n');
    assert.deepEqual(await j.begin(job('API'), job('Page', { waitsFor: ['API'] })), ['API: works now', 'Page: waits for API']);
    // A later request can wait for an earlier one too.
    await j.begin(job('Docs', { waitsFor: ['api'] }));
    const api = await j.works('API');
    assert.equal(fs.readFileSync(path.join(api, 'old.txt'), 'utf8'), 'old, and not committed\n');
    assert.match(git(api, 'status', '--porcelain', 'old.txt'), /^ M/, 'git still tells that it is not committed');
    j.write(api, 'api.txt', 'the API\n');
    await j.look();
    assert.deepEqual(j.runOf('Page').job!.waits, ['API']);
    await j.done('API');
    await j.look();
    assert.deepEqual([j.runOf('Page').job!.waits, j.runOf('Docs').job!.waits], [undefined, undefined]);
    const page = await j.works('Page');
    assert.equal(fs.readFileSync(path.join(page, 'api.txt'), 'utf8'), 'the API\n');
    j.write(page, 'page.txt', 'uses the API\n');
    await j.done('Page');
    assert.deepEqual([j.read('page.txt'), j.read('api.txt'), j.read('old.txt')], ['uses the API\n', 'the API\n', 'old, and not committed\n']);
    assert.match(j.said.at(-1)!.text, /“Page” is done and in your project\. 1 file changed/);
  });

  test('one that needs another is not started if that is given up, and says so', async (t) => {
    const j = jobs(t);
    await j.begin(job('API'), job('Page', { waitsFor: ['API'] }));
    await j.works('API');
    j.save({ ...j.runOf('API'), state: 'aborted' });
    await j.look();
    await j.look();
    assert.equal(j.runOf('Page').state, 'suspended');
    assert.match(j.said.at(-1)!.text, /“Page” was not started, because the result of “API” is not in your project/);
    // The user resumes it anyway.
    j.write(await j.works('Page'), 'page.txt', 'x\n');
    await j.done('Page');
    assert.equal(j.read('page.txt'), 'x\n');
  });

  test('what the user edits meanwhile stays, and a clash with it is combined in the copy first', async (t) => {
    const j = jobs(t);
    await j.begin(job('Login'));
    const cwd = await j.works('Login');
    j.write(cwd, 'a.txt', 'one\nLOGIN\nthree\n');
    j.write(j.folder, 'a.txt', 'one\nmine\nthree\n');
    j.write(j.folder, 'old.txt', 'mine too\n');
    await j.done('Login');
    assert.match(j.asked[0].next!.note, /what the user changed in the project meanwhile[\s\S]*Keep what the user did/);
    assert.equal(j.read('a.txt'), 'one\nmine\nthree\n', 'never overwritten');
    fs.writeFileSync(path.join(cwd, 'a.txt'), 'one\nmine and LOGIN\nthree\n');
    // And again, at another place.
    j.write(j.folder, 'old.txt', 'mine too, later\n');
    await j.solved();
    assert.deepEqual([j.read('a.txt'), j.read('old.txt')], ['one\nmine and LOGIN\nthree\n', 'mine too, later\n']);
    assert.match(j.said.at(-1)!.text, /1 file changed/);
  });

  test('it waits for files that are not saved, for the branch, and for the end of a merge', async (t) => {
    const j = jobs(t);
    const branch = j.it.branch;
    await j.begin(job('Login'));
    j.write(await j.works('Login'), 'a.txt', 'one\nLOGIN\nthree\n');
    j.it.unsaved = [path.join(j.folder, 'a.txt')];
    await j.done('Login');
    await j.look();
    assert.deepEqual([j.said.length, j.read('a.txt')], [1, 'one\ntwo\nthree\n']);
    assert.match(j.said[0].text, /changes in app\/a\.txt that are not saved, so the result waits until you save them/);
    j.it.unsaved = [];
    j.it.branch = 'other';
    await j.look();
    assert.match(j.said[1].text, new RegExp(`at the branch other now, and the work began on ${branch}`));
    j.it.branch = branch;
    const merging = path.join(j.repo, '.git/MERGE_HEAD');
    fs.writeFileSync(merging, git(j.repo, 'rev-parse', 'HEAD'));
    await j.look();
    assert.match(j.said[2].text, /in the middle of a merge/);
    fs.rmSync(merging);
    await j.look();
    assert.equal(j.read('a.txt'), 'one\nLOGIN\nthree\n');
  });

  test('with the switch turned off, they finish and wait on the Runs page', async (t) => {
    const j = jobs(t);
    await j.begin(job('Login'));
    j.write(await j.works('Login'), 'a.txt', 'ONE\ntwo\nthree\n');
    j.it.on = false;
    await j.done('Login');
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n');
    assert.match(j.said[0].text, /Orchestrator is off, so you bring the result into your project yourself/);
    j.it.on = true;
    await j.look();
    assert.equal(j.said.length, 1);
    assert.equal((await j.copies.bring(j.runOf('Login').copy!)).files, 1);
  });

  test('one that failed holds the others up until it is resumed or left out', async (t) => {
    const j = jobs(t);
    await j.begin(job('Good'), job('Bad'));
    j.write(await j.works('Good'), 'good.txt', 'x\n');
    j.write(await j.works('Bad'), 'bad.txt', 'x\n');
    await j.done('Bad', { state: 'failed', problem: 'no more tokens' });
    await j.done('Good');
    await j.look();
    assert.deepEqual(
      j.said.map((s) => s.text),
      ['“Bad” failed, so “Good” waits for it. On the Runs page, resume it, or abort it to leave it out. Then the rest goes into your project.'],
    );
    assert.match(j.orchestra.about(), /"Good" \(\/fix\): done, its result goes in with the others\.[\s\S]*"Bad" \(\/fix\): failed: no more tokens/);
    await j.done('Bad', { state: 'aborted' });
    assert.deepEqual([fs.existsSync(path.join(j.folder, 'good.txt')), fs.existsSync(path.join(j.folder, 'bad.txt'))], [true, false]);
  });

  test('work that was pushed to GitHub does not go into the project too', async (t) => {
    const j = jobs(t);
    const far = path.join(j.dir, 'far.git');
    git(j.dir, 'init', '-q', '--bare', far);
    git(j.repo, 'remote', 'add', 'origin', far);
    git(j.repo, 'push', '-q', 'origin', 'HEAD:main');
    git(j.repo, 'fetch', '-q', 'origin');
    await j.begin(job('Ship'), job('Local'));
    const ship = await j.works('Ship');
    j.write(ship, 'ship.txt', 'x\n');
    git(ship, 'add', 'ship.txt');
    git(ship, 'commit', '-qm', 'ship');
    git(ship, 'push', '-q', 'origin', 'HEAD:refs/heads/ship');
    j.write(await j.works('Local'), 'local.txt', 'x\n');
    await j.done('Ship');
    await j.done('Local');
    assert.deepEqual([fs.existsSync(path.join(j.folder, 'ship.txt')), fs.existsSync(path.join(j.folder, 'local.txt'))], [false, true]);
    assert.match(j.said[0].text, /“Local” is done and in your project.*“Ship” is done and pushed to origin\/ship, so it is not put into your project too\./);
  });

  test('what the project follows although it ignores it stays, and so does what only the user has', async (t) => {
    const j = jobs(t);
    j.write(j.folder, 'kept.log', 'followed\n');
    git(j.repo, 'add', '-f', 'app/kept.log');
    git(j.repo, 'commit', '-qm', 'log');
    await j.begin(job('Login'));
    const cwd = await j.works('Login');
    // Comes while the job works.
    j.write(j.folder, '.gitignore', '*.log\n');
    j.write(j.folder, 'later.log', 'followed too\n');
    git(j.repo, 'add', '-f', 'app/later.log', 'app/.gitignore');
    git(j.repo, 'commit', '-qm', 'more');
    j.write(j.folder, 'secret.txt', 'of the user\n');
    j.write(cwd, 'a.txt', 'ONE\ntwo\nthree\n');
    await j.done('Login');
    assert.deepEqual([j.read('a.txt'), j.read('kept.log'), j.read('later.log'), j.read('secret.txt')], ['ONE\ntwo\nthree\n', 'followed\n', 'followed too\n', 'of the user\n']);
    assert.match(j.said[0].text, /1 file changed/);
  });

  test('titles have to tell them apart, and nothing starts if one of them is wrong', async (t) => {
    const j = jobs(t);
    await assert.rejects(j.begin(job('A'), job('a')), /a job named "a" already|a job named "A" already/);
    await assert.rejects(j.begin(job('A', { waitsFor: ['B'] }), job('B', { waitsFor: ['A'] })), /wait for each other: A, B/);
    await assert.rejects(j.begin(job('A', { waitsFor: ['C'] })), /no job named "C"/);
    await assert.rejects(j.begin(job(' ')), /give each job a title/);
    assert.deepEqual([j.store.list(j.folder, () => true).length, j.orchestra.about()], [0, 'There are no jobs.']);
    await j.begin(job('A'));
    await assert.rejects(j.begin(job('A')), /already/);
    // One that is over has nothing to wait for.
    await j.works('A');
    await j.done('A');
    assert.match(j.said[0].text, /Nothing had to change in your project/);
    assert.deepEqual(await j.begin(job('B', { waitsFor: ['A'] })), ['B: works now']);
  });
});
