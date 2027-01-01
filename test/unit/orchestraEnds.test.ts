import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { git } from '../helpers/copies';
import { failed, job, jobs } from '../helpers/jobs';

// Jobs of a chat where something unusual happens, most of it found by reviews.

// Each one waits for git most of the time.
describe('jobs, at the end', { concurrency: 4 }, () => {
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

  test('switched off while it waits for the branch, nothing goes in any more', async (t) => {
    const j = jobs(t);
    const { branch } = j.it;
    await j.begin(job('One'), job('Two'));
    for (const title of ['One', 'Two']) j.write(await j.works(title), `${title}.txt`, 'x\n');
    j.it.branch = 'other';
    await j.done('One');
    await j.done('Two');
    j.it.on = false;
    j.it.branch = branch;
    await j.look();
    assert.match(j.said.at(-1)!.text, /Orchestrator is off/);
    assert.equal(fs.existsSync(path.join(j.folder, 'One.txt')), false);
  });

  test('a check that failed at last is run again, and one that is only noted holds nothing up', async (t) => {
    const hook = (state: 'passed' | 'failed', started: number) => ({ step: 0, command: 'npm test', state, started });
    const j = jobs(t, { hooks: ['npm test'] });
    await j.begin(job('Login'));
    j.write(await j.works('Login'), 'a.txt', 'ONE\ntwo\nthree\n');
    j.it.outcomes = [failed('no')];
    await j.done('Login', { hooks: [hook('passed', 1), hook('failed', 2)] });
    assert.equal(j.asked.length, 1);
    await j.solved();
    assert.match(j.said[0].text, /Passed: `npm test`\./);
    await j.begin(job('Again'));
    j.write(await j.works('Again'), 'b.txt', 'x\n');
    await j.done('Again', { hooks: [hook('failed', 1), hook('passed', 2)] });
    assert.equal(j.ran.length, 3, 'what ran during the work says nothing about the end of it');

    const n = jobs(t, { hooks: ['npm run lint'], onFail: 'note' });
    await n.begin(job('Login'));
    n.write(await n.works('Login'), 'a.txt', 'ONE\ntwo\nthree\n');
    n.it.outcomes = [failed('no')];
    await n.done('Login');
    assert.match(n.said[0].text, /in your project.*Failed, which the workflow only notes: `npm run lint`\./);
  });

  test('a file that the user renamed without git keeps its new name, and gets the change', async (t) => {
    const j = jobs(t);
    const text = Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join('');
    j.write(j.folder, 'big.txt', text);
    git(j.repo, 'add', 'app/big.txt');
    git(j.repo, 'commit', '-qm', 'big');
    await j.begin(job('Login'), job('Other'));
    const [one, two] = [await j.works('Login'), await j.works('Other')];
    j.write(one, 'big.txt', text.replace('line 3\n', 'line three\n'));
    j.write(two, 'b.txt', 'x\n');
    fs.renameSync(path.join(j.folder, 'big.txt'), path.join(j.folder, 'renamed.txt'));
    await j.done('Login');
    await j.done('Other');
    assert.equal(j.asked.length, 0);
    assert.equal(fs.existsSync(path.join(j.folder, 'big.txt')), false);
    assert.match(j.read('renamed.txt'), /line three/);
  });

  test('half-removed marks count too, but not a line that the file has anyway', async (t) => {
    const j = jobs(t);
    j.write(j.folder, 'a.txt', 'Title\n=======\none\n');
    git(j.repo, 'commit', '-qam', 'title');
    await j.begin(job('First'), job('Second'));
    for (const title of ['First', 'Second']) j.write(await j.works(title), 'a.txt', `Title\n=======\n${title}\n`);
    await j.done('First');
    await j.done('Second');
    const file = path.join(j.asked[0].cwd!, 'a.txt');
    fs.writeFileSync(file, 'Title\n=======\nFirst\n||||||| abc\nSecond\n');
    await j.solved();
    assert.equal(j.asked.length, 2);
    fs.writeFileSync(file, 'Title\n=======\nFirst\nSecond\n');
    await j.solved();
    assert.equal(j.read('a.txt'), 'Title\n=======\nFirst\nSecond\n');
  });

  test('a repository inside of the project that moves on meanwhile is not in the way', async (t) => {
    const j = jobs(t);
    const inner = path.join(j.dir, 'inner');
    fs.mkdirSync(inner);
    const commit = () => (git(inner, 'commit', '-q', '--allow-empty', '-m', 'x'), git(inner, 'rev-parse', 'HEAD').trim());
    git(inner, 'init', '-q');
    const bump = (id: string) => (git(j.repo, 'update-index', '--add', '--cacheinfo', `160000,${id},vendor`), git(j.repo, 'commit', '-qm', 'vendor'));
    bump(commit());
    await j.begin(job('Login'), job('Other'));
    j.write(await j.works('Login'), 'a.txt', 'ONE\ntwo\nthree\n');
    j.write(await j.works('Other'), 'b.txt', 'x\n');
    const now = commit();
    bump(now);
    await j.done('Login');
    await j.done('Other');
    assert.match(j.said[0].text, /2 files changed/);
    assert.match(git(j.repo, 'ls-files', '-s', 'vendor'), new RegExp(now));
  });

  test('undo waits for what is not saved, and is still there if nothing of it is', async (t) => {
    const j = jobs(t);
    await j.begin(job('Login'));
    j.write(await j.works('Login'), 'a.txt', 'ONE\ntwo\nthree\n');
    await j.done('Login');
    const undo = () => j.orchestra.undo(j.said[0].undo!);
    j.it.unsaved = [path.join(j.folder, 'a.txt')];
    await assert.rejects(undo(), /changes in app\/a\.txt that are not saved/);
    j.it.unsaved = [];
    j.write(j.folder, 'a.txt', 'one\ntwo\nthree\n');
    await assert.rejects(undo(), /nothing of it is in the project now/);
    j.write(j.folder, 'a.txt', 'ONE\ntwo\nthree\n');
    assert.equal(await undo(), 1);
  });
});
