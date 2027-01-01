import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { failed, job, jobs } from '../helpers/jobs';

// What happens while the checks run, which can take minutes.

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
describe('jobs, while the checks run', { concurrency: 4 }, () => {
  for (const which of ['main', 'other'] as const)
    test(`a job that is given up stays out (${which})`, async (t) => {
      const j = jobs(t, { hooks: ['npm test'] });
      await two(j);
      let gone = '';
      once(j, (cwd) => {
        const main = j.runOf('A').cwd === cwd ? 'A' : 'B';
        gone = which === 'main' ? main : main === 'A' ? 'B' : 'A';
        j.save({ ...j.runOf(gone), state: 'aborted' });
      });
      await j.done('B');
      const stays = gone === 'A' ? 'B' : 'A';
      assert.deepEqual(inProject(j, 'A.txt', 'B.txt'), [`${stays}.txt`]);
      assert.match(j.said[0].text, new RegExp(`^“${stays}” is done and in your project`));
      assert.equal(j.ran.length, 2);
    });

  test('another job that somebody works on again is waited for', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await two(j);
    let other = '';
    once(j, (cwd) => {
      other = j.runOf('A').cwd === cwd ? 'B' : 'A';
      j.it.used = j.runOf(other).id;
      j.write(j.runOf(other).cwd!, 'half.txt', 'half\n');
    });
    await j.done('B');
    assert.deepEqual([inProject(j, 'A.txt', 'B.txt', 'half.txt'), j.said], [[], []]);
    j.write(j.runOf(other).cwd!, 'half.txt', 'whole\n');
    j.it.used = '';
    await j.look();
    assert.equal(j.read('half.txt'), 'whole\n');
    assert.equal(j.ran.length, 2);
  });

  test('what its lead made meanwhile is kept and checked, also if its turn is over by then', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('A'));
    j.write(await j.works('A'), 'A.txt', 'A\n');
    j.it.takes = 700;
    once(j, (cwd) => {
      j.it.used = j.runOf('A').id;
      j.write(cwd, 'more.txt', 'more\n');
      setTimeout(() => (j.it.used = ''), 400);
    });
    await j.done('A');
    assert.deepEqual(inProject(j, 'A.txt', 'more.txt'), ['A.txt', 'more.txt']);
    assert.equal(j.ran.length, 2);
  });

  test('what changed by hand or by the checks stays in the copy, and is named', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('A'));
    const cwd = await j.works('A');
    j.write(cwd, 'A.txt', 'A\n');
    once(j, () => {
      j.write(cwd, 'report.txt', 'x\n');
      j.write(cwd, 'a.txt', 'one\ntwo\nTHREE\n');
    });
    await j.done('A');
    assert.deepEqual(inProject(j, 'A.txt', 'report.txt'), ['A.txt']);
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n');
    assert.equal(fs.existsSync(path.join(cwd, 'report.txt')), true);
    assert.match(j.said[0].text, /Changed while the checks ran, so it is only in the copy: app\/a\.txt, app\/report\.txt\./);
  });

  test('what the checks write does not come in when the project changed too, and not after a failed check', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('A'));
    const cwd = await j.works('A');
    j.write(cwd, 'A.txt', 'A\n');
    j.write(cwd, 'old.txt', 'of A\nold\n');
    j.write(j.folder, 'old.txt', 'old\n');
    j.it.during = () => j.write(cwd, 'a.txt', 'of the check\n');
    j.it.outcomes = [failed('a')];
    await j.done('A');
    assert.equal(fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n');
    once(j, () => {
      j.write(cwd, 'a.txt', 'of the check\n');
      j.write(j.folder, 'A.txt', 'A\n');
    });
    await j.solved();
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n');
    assert.match(j.said.at(-1)!.text, /^“A” is done and in your project/);
  });
});
