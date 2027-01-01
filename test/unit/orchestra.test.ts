import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { git } from '../helpers/copies';
import { failed, job, jobs } from '../helpers/jobs';

// Jobs that a chat handed over, and what becomes of their results.

// Each one waits for git most of the time.
describe('jobs', { concurrency: 4 }, () => {
  test('results in different files go into the project together, without a commit and without an agent', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    const { write, folder } = j;
    assert.deepEqual(await j.begin(job('Login'), job('Dark mode')), ['Login: works now', 'Dark mode: works now']);
    const [login, dark] = [await j.works('Login'), await j.works('Dark mode')];
    write(login, 'a.txt', 'ONE\ntwo\nthree\n');
    write(dark, 'dark.css', 'black\n');
    await j.done('Login');
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n', 'nothing goes in before all of them are done');
    const last = j.done('Dark mode');
    j.orchestra.look(); // as the window does on every change
    await last;
    assert.deepEqual([j.read('a.txt'), j.read('dark.css')], ['ONE\ntwo\nthree\n', 'black\n']);
    assert.equal(git(j.repo, 'log', '--oneline').trim().split('\n').length, 1);
    assert.equal(git(j.repo, 'diff', '--cached', '--name-only'), '', 'nothing is staged');
    assert.deepEqual([j.asked.length, j.ran.length], [0, 1]);
    assert.equal(j.said.length, 1);
    assert.equal(j.said[0].text, '“Login” and “Dark mode” are done and in your project. 2 files changed, nothing is committed. Passed on the combined result: `npm test`.');
    assert.ok(j.runOf('Login').copy!.brought && j.runOf('Dark mode').copy!.brought);

    // Undo takes out only that.
    write(folder, 'a.txt', 'ONE\ntwo\nthree\nmine\n');
    assert.equal(j.orchestra.stands(j.said[0].undo!), 'canUndo');
    assert.equal(await j.orchestra.undo(j.said[0].undo!), 2);
    assert.deepEqual([j.read('a.txt'), fs.existsSync(path.join(folder, 'dark.css'))], ['one\ntwo\nthree\nmine\n', false]);
    await assert.rejects(j.orchestra.undo(j.said[0].undo!), /not in the project any more/);
    // It can still be brought over by hand.
    assert.equal((await j.copies.bring(j.runOf('Dark mode').copy!)).files, 1);
  });

  test('undo changes nothing if the user edited the same lines since then', async (t) => {
    const j = jobs(t);
    await j.begin(job('Login'));
    j.write(await j.works('Login'), 'a.txt', 'ONE\ntwo\nthree\n');
    await j.done('Login');
    assert.match(j.said[0].text, /^“Login” is done and in your project\. 1 file changed, nothing is committed\. Nobody checked the result, because the workflow has no command for it/);
    j.write(j.folder, 'a.txt', 'ONE more\ntwo\nthree\n');
    await assert.rejects(j.orchestra.undo(j.said[0].undo!), /were changed since then: app\/a\.txt\. Nothing was undone/);
    assert.equal(j.read('a.txt'), 'ONE more\ntwo\nthree\n');
    assert.equal(j.orchestra.stands(j.said[0].undo!), 'canUndo');
  });

  test('where two add to the end of a file, the lead of one combines them, and lost lines are named', async (t) => {
    const j = jobs(t);
    await j.begin(job('Install part'), job('Usage part'));
    const [one, two] = [await j.works('Install part'), await j.works('Usage part')];
    j.write(one, 'a.txt', 'one\ntwo\nthree\n# Install\nrun npm install\n');
    j.write(two, 'a.txt', 'one\ntwo\nthree\n# Usage\nrun npm start\n');
    await j.done('Install part', { summary: 'Wrote how to install it.' });
    await j.done('Usage part', { summary: 'Wrote how to use it.' });
    assert.equal(j.asked.length, 1);
    const { next, cwd } = j.asked[0];
    assert.match(next!.note, /changed the same places as yours in: app\/a\.txt/);
    assert.match(next!.note, /Please do: (Install|Usage) part[\s\S]*Wrote how to/);
    const file = path.join(cwd!, 'a.txt');
    assert.match(fs.readFileSync(file, 'utf8'), /<<<<<<<[\s\S]*Install[\s\S]*=======[\s\S]*Usage[\s\S]*>>>>>>>/);
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n');

    // With marks that are left, it is asked again.
    await j.solved();
    assert.equal(j.asked.length, 2);
    assert.match(j.asked[1].next!.note, /still marks of git in app\/a\.txt/);
    fs.writeFileSync(file, 'one\ntwo\nthree\n# Install\nrun npm install\n# Usage\n');
    await j.solved('Put them one after the other.');
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n# Install\nrun npm install\n# Usage\n');
    assert.match(j.said.at(-1)!.text, /are done and in your project\. 1 file changed.*Nobody checked the result.*this line is gone, so look whether that is right:\napp\/a\.txt: run npm start$/s);
    const main = j.store.read(j.asked[0].id)!;
    assert.deepEqual([main.state, main.next], ['done', undefined]);
    assert.match(main.summary!, /^Wrote how to .*\n\nWhen the results were combined: Put them one after the other\.$/);
  });

  test('after three tries nothing goes in, and the user can leave that job out', async (t) => {
    const j = jobs(t);
    await j.begin(job('First'), job('Second'));
    for (const [title, word] of [
      ['First', 'FIRST'],
      ['Second', 'SECOND'],
    ])
      j.write(await j.works(title), 'a.txt', `one\n${word}\nthree\n`);
    await j.done('First');
    await j.done('Second');
    for (let i = 0; i < 3; i++) await j.solved();
    assert.equal(j.asked.length, 3);
    const main = j.store.read(j.asked[0].id)!;
    assert.deepEqual([main.state, main.problem], ['failed', 'app/a.txt still has marks of a clash']);
    assert.match(j.said.at(-1)!.text, /^Nothing went into your project yet, because app\/a\.txt still has marks of a clash after 3 tries\./);
    await j.look();
    assert.equal(j.said.length, 1, 'said once');
    assert.equal(j.read('a.txt'), 'one\ntwo\nthree\n');
    // Without it, the other one goes in as it was.
    j.save({ ...main, state: 'aborted' });
    await j.look();
    assert.equal(j.read('a.txt'), main.job!.name === 'First' ? 'one\nSECOND\nthree\n' : 'one\nFIRST\nthree\n');
  });

  test('a resumed one gets the tries again', async (t) => {
    const j = jobs(t);
    await j.begin(job('First'), job('Second'));
    for (const title of ['First', 'Second']) j.write(await j.works(title), 'a.txt', `one\n${title}\nthree\n`);
    await j.done('First');
    await j.done('Second');
    for (let i = 0; i < 3; i++) await j.solved();
    const main = j.store.read(j.asked[0].id)!;
    assert.equal(main.state, 'failed');
    fs.writeFileSync(path.join(main.cwd!, 'a.txt'), 'one\nFirst and Second\nthree\n');
    await j.solved();
    assert.equal(j.read('a.txt'), 'one\nFirst and Second\nthree\n');
  });

  test('what fits but breaks is found by the checks, and its lead fixes it in the copy', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('Rename'), job('Caller'));
    const [one, two] = [await j.works('Rename'), await j.works('Caller')];
    j.write(one, 'a.txt', 'renamed\ntwo\nthree\n');
    j.write(two, 'new.txt', 'calls one\n');
    j.it.outcomes = [failed('one is not defined')];
    await j.done('Rename');
    await j.done('Caller');
    assert.match(j.asked[0].next!.note, /ran `npm test` there\. It failed: exit code 1[\s\S]*one is not defined[\s\S]*and not the check/);
    assert.equal(fs.existsSync(path.join(j.folder, 'new.txt')), false);
    fs.writeFileSync(path.join(j.asked[0].cwd!, 'new.txt'), 'calls renamed\n');
    await j.solved();
    assert.equal(j.read('new.txt'), 'calls renamed\n');
    assert.equal(j.ran.length, 2);
  });

  test('if the checks keep failing, nothing goes in', async (t) => {
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('One'), job('Two'));
    for (const title of ['One', 'Two']) j.write(await j.works(title), `${title}.txt`, 'x\n');
    j.it.outcomes = [failed('a'), failed('b'), failed('c')];
    await j.done('One');
    await j.done('Two');
    await j.solved();
    await j.solved();
    assert.equal(j.store.read(j.asked[0].id)!.problem, '`npm test` still fails (exit code 1)');
    assert.equal(fs.existsSync(path.join(j.folder, 'One.txt')), false);
  });
});
