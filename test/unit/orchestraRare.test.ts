import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { git } from '../helpers/copies';
import { failed, job, jobs } from '../helpers/jobs';

// What can happen to jobs of a chat, but rarely does.

// Each one waits for git most of the time.
describe('jobs, rare', { concurrency: 4 }, () => {
  test('a file that the user made a folder of stays a folder', async (t) => {
    const j = jobs(t);
    await j.begin(job('Login'));
    const cwd = await j.works('Login');
    j.write(cwd, 'old.txt', 'changed by the job\n');
    j.write(cwd, 'new.txt', 'x\n');
    fs.rmSync(path.join(j.folder, 'old.txt'));
    fs.mkdirSync(path.join(j.folder, 'old.txt'));
    j.write(j.folder, 'old.txt/in.txt', 'of the user\n');
    git(j.repo, 'add', '-A');
    await j.done('Login');
    await j.solved('Left it out.');
    assert.deepEqual(fs.readdirSync(j.folder).sort(), ['.claude', 'a.txt', 'new.txt', 'old.txt']);
    assert.equal(j.read('old.txt/in.txt'), 'of the user\n');
    assert.match(j.said[0].text, /1 file changed.*Two sides changed app\/old\.txt/);
  });

  test('a git repository that a job made is named, and nothing is lost in silence', async (t) => {
    const j = jobs(t);
    await j.begin(job('One'), job('Two'));
    for (const title of ['One', 'Two']) {
      const cwd = await j.works(title);
      fs.mkdirSync(path.join(cwd, title));
      git(path.join(cwd, title), 'init', '-q');
      j.write(cwd, `${title}/x.txt`, 'x\n');
      git(path.join(cwd, title), 'add', '-A');
      git(path.join(cwd, title), 'commit', '-qm', 'x');
    }
    await j.done('One');
    await j.done('Two');
    j.it.expected = [...j.it.problems];
    assert.match(j.said[0].text, /could not be put into your project: app\/(One|Two) has a git repository of its own/);
  });

  test('after the checks it looks again at the branch and at who works in the copy', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    const { branch } = j.it;
    await j.begin(job('Login'));
    const cwd = await j.works('Login');
    j.write(cwd, 'a.txt', 'ONE\ntwo\nthree\n');
    j.it.during = () => (j.it.branch = 'other');
    await j.done('Login');
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n');
    assert.match(j.said[0].text, /at the branch other now/);
    j.it.branch = branch;
    // The user opens its chat and lets it write more.
    j.write(cwd, 'a.txt', 'ONE\ntwo\nTHREE\n');
    j.it.during = () => {
      j.it.used = j.runOf('Login').id;
      j.write(cwd, 'more.txt', 'x\n');
    };
    await j.look();
    assert.equal(fs.existsSync(path.join(cwd, 'more.txt')), true);
    assert.equal(fs.existsSync(path.join(j.folder, 'more.txt')), false);
    j.it.during = () => {};
    j.it.used = '';
    await j.look();
    assert.deepEqual([j.read('a.txt'), j.read('more.txt'), j.ran.length], ['ONE\ntwo\nTHREE\n', 'x\n', 3]);
  });

  test('what is brought over by hand is there for the next job, and can be undone', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('API'), job('Page', { waitsFor: ['API'] }));
    j.write(await j.works('API'), 'api.txt', 'the API\n');
    j.it.outcomes = [failed('a'), failed('b'), failed('c')];
    await j.done('API');
    await j.solved();
    await j.solved();
    const before = j.runOf('API');
    assert.equal(before.state, 'failed');
    await j.orchestra.beforeBring(before);
    const brought = await j.copies.bring(before.copy!);
    j.store.patch(before.id, { copy: brought.copy });
    await j.orchestra.broughtByHand(before, brought);
    await j.orchestra.settled();
    assert.equal(fs.readFileSync(path.join(await j.works('Page'), 'api.txt'), 'utf8'), 'the API\n');
    assert.equal(j.orchestra.stands(before.job!.group), 'canUndo');
    assert.equal(await j.orchestra.undo(before.job!.group), 1);
    assert.equal(fs.existsSync(path.join(j.folder, 'api.txt')), false);
  });

  test('work that fell away is named also if nothing else is left', async (t) => {
    const j = jobs(t);
    await j.begin(job('Login'));
    j.write(await j.works('Login'), 'old.txt', 'changed\n');
    fs.rmSync(path.join(j.folder, 'old.txt'));
    await j.done('Login');
    await j.solved();
    assert.match(j.said[0].text, /“Login” is done\. Nothing of it came into your project\. Two sides changed app\/old\.txt/);
  });

  test('one that is given up after its work was combined is taken out again', async (t) => {
    const j = jobs(t);
    await j.begin(job('First'), job('Second'));
    for (const title of ['First', 'Second']) j.write(await j.works(title), 'a.txt', `one\n${title}\nthree\n`);
    await j.done('First');
    await j.done('Second');
    const main = j.asked[0].job!.name;
    const other = main === 'First' ? 'Second' : 'First';
    j.save({ ...j.runOf(other), state: 'aborted' });
    await j.solved();
    assert.equal(j.read('a.txt'), `one\n${main}\nthree\n`);
  });

  test('a pushed job names what it did not commit', async (t) => {
    const j = jobs(t);
    const far = path.join(j.dir, 'far.git');
    git(j.dir, 'init', '-q', '--bare', far);
    git(j.repo, 'remote', 'add', 'origin', far);
    await j.begin(job('Ship'));
    const ship = await j.works('Ship');
    j.write(ship, 'ship.txt', 'x\n');
    git(ship, 'add', 'ship.txt');
    git(ship, 'commit', '-qm', 'ship');
    git(ship, 'push', '-q', 'origin', 'HEAD:refs/heads/ship');
    j.write(ship, 'forgotten.txt', 'x\n');
    await j.done('Ship');
    assert.match(j.said[0].text, /is not put into your project too\. It did not commit app\/forgotten\.txt, which you find in its copy\.$/);
  });
});
