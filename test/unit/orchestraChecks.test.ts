import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { inProject, job, jobs, once, two } from '../helpers/jobs';

// What happens while the checks run, which can take minutes.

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
      assert.deepEqual(inProject(j, 'of-A.txt', 'of-B.txt'), [`of-${stays}.txt`]);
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
    assert.deepEqual([inProject(j, 'of-A.txt', 'of-B.txt', 'half.txt'), j.said], [[], []]);
    j.write(j.runOf(other).cwd!, 'half.txt', 'whole\n');
    j.it.used = '';
    await j.look();
    assert.equal(j.read('half.txt'), 'whole\n');
    assert.equal(j.ran.length, 2);
  });

  test('what its lead made meanwhile is kept and checked, also if its turn is over by then', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('A'));
    j.write(await j.works('A'), 'of-A.txt', 'A\n');
    j.it.takes = 700;
    once(j, (cwd) => {
      j.it.used = j.runOf('A').id;
      j.write(cwd, 'more.txt', 'more\n');
      setTimeout(() => (j.it.used = ''), 400);
    });
    await j.done('A');
    assert.deepEqual(inProject(j, 'of-A.txt', 'more.txt'), ['of-A.txt', 'more.txt']);
    assert.equal(j.ran.length, 2);
  });
});
