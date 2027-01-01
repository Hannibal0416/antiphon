import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { failed, job, jobs } from '../helpers/jobs';

// What happens while the checks run: the user goes on, gives a job up, or closes the window.

const two = async (j: ReturnType<typeof jobs>) => {
  await j.begin(job('A'), job('B'));
  for (const title of ['A', 'B']) j.write(await j.works(title), `${title}.txt`, `${title}\n`);
  await j.done('A');
};
const inProject = (j: ReturnType<typeof jobs>, ...files: string[]) => files.filter((f) => fs.existsSync(path.join(j.folder, f)));
const once = (j: ReturnType<typeof jobs>, what: (cwd: string) => void) =>
  (j.it.during = (cwd) => {
    j.it.during = () => {};
    what(cwd);
  });

// Each one waits for git most of the time.
describe('jobs, while the checks run and the user goes on', { concurrency: 4 }, () => {
  test('the user goes on elsewhere, and the checks run only once', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('A'));
    j.write(await j.works('A'), 'A.txt', 'A\n');
    let n = 0;
    j.it.during = () => j.write(j.folder, 'a.txt', `one\ntwo\n${++n}\n`);
    await j.done('A');
    assert.deepEqual([j.read('A.txt'), j.read('a.txt'), j.ran.length], ['A\n', 'one\ntwo\n1\n', 1]);
    assert.match(j.said[0].text, /Passed, before your last changes: `npm test`/);
  });

  test('the user goes on in the same file all the time, and it still comes in', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    const put = (at: number, text: string, all = lines) => all.map((line, i) => (i === at ? text : line));
    j.write(j.folder, 'a.txt', `${lines.join('\n')}\n`);
    await j.begin(job('A'));
    const cwd = await j.works('A');
    j.write(cwd, 'a.txt', `${put(0, 'of A').join('\n')}\n`);
    let n = 0;
    j.it.during = () => j.write(j.folder, 'a.txt', `${put(29, `user ${++n}`).join('\n')}\n`);
    await j.done('A');
    assert.equal(j.ran.length, 3);
    assert.equal(j.read('a.txt'), `${put(0, 'of A', put(29, 'user 3')).join('\n')}\n`);
  });

  test('a job is given up after the lead of the other went on in the same copy: nothing of that is lost', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await two(j);
    j.it.outcomes = [failed('a'), failed('b'), failed('c')];
    await j.done('B');
    await j.solved();
    await j.solved();
    const main = j.asked[0].job!.name;
    const other = main === 'A' ? 'B' : 'A';
    const { cwd } = j.runOf(main);
    j.write(cwd!, 'later.txt', 'later\n');
    j.save({ ...j.runOf(other), state: 'aborted' });
    j.save({ ...j.runOf(main), state: 'done' });
    await j.look();
    assert.equal(fs.existsSync(path.join(cwd!, 'later.txt')), true);
    assert.deepEqual(inProject(j, 'A.txt', 'B.txt', 'later.txt'), []);
    assert.match(j.said.at(-1)!.text, /You gave up “[AB]”, but that work is combined in the copy of “[AB]” already, and app\/later\.txt changed there after that/);
  });

  test('the user makes the same change as the checks, and it stays', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('A'));
    const cwd = await j.works('A');
    j.write(cwd, 'a.txt', 'ONE\ntwo\nthree\n');
    j.it.during = () => {
      j.write(cwd, 'old.txt', 'formatted\n');
      j.write(j.folder, 'old.txt', 'formatted\n');
      j.write(j.folder, 'a.txt', 'one\ntwo\nthree\nfour\n');
    };
    await j.done('A');
    assert.equal(j.read('old.txt'), 'formatted\n');
  });

  test('another job is given up or worked on: what the checks wrote still stays out', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await two(j);
    once(j, (cwd) => {
      const other = j.runOf('A').cwd === cwd ? 'B' : 'A';
      j.write(cwd, 'report.txt', 'x\n');
      j.write(cwd, 'a.txt', 'of the check\n');
      j.save({ ...j.runOf(other), state: 'aborted' });
    });
    await j.done('B');
    assert.equal(inProject(j, 'A.txt', 'B.txt', 'report.txt').length, 1);
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n');
    assert.match(j.said[0].text, /^“[AB]” is done and in your project/);
  });

  test('the window closes meanwhile: what its lead made stays, and what the checks wrote doesn’t', async (t) => {
    for (const isLead of [true, false]) {
      const j = jobs(t, { hooks: ['npm test'] });
      await j.begin(job('A'));
      const cwd = await j.works('A');
      j.write(cwd, 'A.txt', 'A\n');
      j.it.takes = 500;
      once(j, () => {
        if (isLead) j.it.used = j.runOf('A').id;
        j.write(cwd, 'more.txt', 'more\n');
        j.write(cwd, 'a.txt', 'changed\n');
        setTimeout(() => j.orchestra.dispose(), 400);
      });
      await j.done('A');
      j.it.used = '';
      j.it.takes = 0;
      const next = j.open();
      next.look();
      await next.settled();
      next.dispose();
      assert.deepEqual(inProject(j, 'A.txt', 'more.txt'), isLead ? ['A.txt', 'more.txt'] : ['A.txt']);
      assert.equal(j.read('a.txt'), isLead ? 'changed\n' : 'one\ntwo\nthree\n');
      if (!isLead) assert.match(j.said.at(-1)!.text, /taken back there: app\/a\.txt, app\/more\.txt\. Git still has it, such as with `git show \w{12}:app\/a\.txt`/);
    }
  });
});
