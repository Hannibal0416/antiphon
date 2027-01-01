import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { git } from '../helpers/copies';
import { failed, inProject, job, jobs, once } from '../helpers/jobs';

// What the checks write in the copy, or somebody else while they run.

// Each one waits for git most of the time.
describe('jobs, what the checks write', { concurrency: 4 }, () => {
  test('what the checks write does not come into the project', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('One'), job('Two'));
    for (const title of ['One', 'Two']) j.write(await j.works(title), `${title}.txt`, 'x\n');
    j.it.leaves = 'report.xml';
    j.it.outcomes = [failed('a')];
    await j.done('One');
    await j.done('Two');
    await j.solved();
    assert.match(j.said[0].text, /2 files changed/);
    assert.equal(fs.existsSync(path.join(j.folder, 'report.xml')), false);
  });

  test('what changed by hand or by the checks stays in the copy, and is named', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('A'));
    const cwd = await j.works('A');
    j.write(cwd, 'of-A.txt', 'A\n');
    once(j, () => {
      j.write(cwd, 'report.txt', 'x\n');
      j.write(cwd, 'a.txt', 'one\ntwo\nTHREE\n');
    });
    await j.done('A');
    assert.deepEqual(inProject(j, 'of-A.txt', 'report.txt'), ['of-A.txt']);
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n');
    assert.equal(fs.existsSync(path.join(cwd, 'report.txt')), true);
    assert.match(j.said[0].text, /Changed while the checks ran, so it is only in the copy: app\/a\.txt, app\/report\.txt\./);
  });

  test('what the checks write does not come in when the project changed too, and not after a failed check', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('A'));
    const cwd = await j.works('A');
    j.write(cwd, 'of-A.txt', 'A\n');
    j.write(cwd, 'old.txt', 'of A\nold\n');
    j.write(j.folder, 'old.txt', 'old\n');
    j.it.during = () => j.write(cwd, 'a.txt', 'of the check\n');
    j.it.outcomes = [failed('a')];
    await j.done('A');
    assert.equal(fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n');
    once(j, () => {
      j.write(cwd, 'a.txt', 'of the check\n');
      j.write(j.folder, 'of-A.txt', 'A\n');
    });
    await j.solved();
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n');
    assert.match(j.said.at(-1)!.text, /^“A” is done and in your project/);
  });

  test('the window closes meanwhile: what its lead made stays, and what the checks wrote doesn’t', async (t) => {
    for (const isLead of [true, false]) {
      const j = jobs(t, { hooks: ['npm test'] });
      await j.begin(job('A'));
      const cwd = await j.works('A');
      j.write(cwd, 'of-A.txt', 'A\n');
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
      assert.deepEqual(inProject(j, 'of-A.txt', 'more.txt'), isLead ? ['of-A.txt', 'more.txt'] : ['of-A.txt']);
      assert.equal(j.read('a.txt'), isLead ? 'changed\n' : 'one\ntwo\nthree\n');
      if (!isLead) assert.match(j.said.at(-1)!.text, /taken back there: app\/a\.txt, app\/more\.txt\. Git still has it, such as with `git show \w{12}:app\/a\.txt`/);
    }
  });

  test('what was taken back is named also if nothing comes in at last', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('A'));
    const cwd = await j.works('A');
    j.write(cwd, 'of-A.txt', 'A\n');
    once(j, () => j.write(cwd, 'hand.txt', 'by hand\n'));
    j.it.outcomes = [failed('a'), failed('b'), failed('c')];
    await j.done('A');
    await j.solved();
    await j.solved();
    const { text } = j.said.at(-1)!;
    assert.match(text, /^Nothing went into your project yet.*taken back there: app\/hand\.txt\. Git still has it/);
    const [, tree, file] = /git show (\w+):([^`]+)`/.exec(text)!;
    assert.equal(git(j.repo, 'show', `${tree}:${file}`), 'by hand\n');
  });
});
