import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { Orchestra, type Job } from '@antiphon/core/runs/orchestra';
import { RunStore } from '@antiphon/core/runs/store';
import type { Outcome } from '@antiphon/core/runs/stepHooks';
import type { Run, RunJob } from '@antiphon/shared/runs/api';
import { git, repository } from '../helpers/copies';

// Jobs that a chat handed over, with real copies of a real project. The agents are played by the test.

const job = (title: string, more: Partial<Job> = {}): Job => ({ workflow: 'fix', title, request: `Please do: ${title}`, ...more });

function jobs(t: TestContext, o: { hooks?: string[]; pid?: number } = {}) {
  const r = repository(t);
  const store = new RunStore(path.join(r.dir, 'runs'));
  const here = new Set<string>();
  const ids = new Map<string, string>();
  const said: { text: string; undo?: string }[] = [];
  const asked: Run[] = [];
  const ran: string[] = [];
  const it = {
    on: true,
    branch: git(r.repo, 'branch', '--show-current').trim(),
    allowed: o.hooks ?? [],
    unsaved: [] as string[],
    /** What the commands say, the first one first. Then they pass. */
    outcomes: [] as Outcome[],
  };
  const save = (run: Run) => {
    if (['queued', 'working', 'waiting'].includes(run.state)) here.add(run.id);
    else here.delete(run.id);
    store.save(run);
  };
  const open = () =>
    new Orchestra({
      folder: r.folder,
      dir: path.join(r.dir, 'jobs'),
      runs: () => store.list(r.folder, (id) => here.has(id)),
      save,
      copies: r.copies,
      background: {
        start(workflow: string, request: string, background: 'copy' | 'project', _auto = false, agent = 'copilot' as const, id = '', own?: RunJob) {
          const steps = [{ title: 'Work', agents: ['dev'], ...(o.hooks && { hooks: o.hooks.map((command) => ({ command, onFail: 'fix' as const })) }) }];
          const now = Date.now();
          ids.set(own!.name, id);
          save({
            id,
            workflow: `/${workflow}`,
            steps,
            at: -1,
            state: 'queued',
            title: request,
            request,
            agent,
            folder: r.folder,
            background,
            agents: [],
            started: now + ids.size,
            updated: now,
            job: own,
          });
          return { inLine: false };
        },
        begin: (id: string) => save({ ...store.read(id)!, job: { ...store.read(id)!.job!, waits: undefined } }),
        end: async (id: string, state: 'suspended' | 'aborted') => save({ ...store.read(id)!, state }),
      },
      goOn: async (run) => {
        asked.push(run);
        save({ ...run, state: 'working' });
      },
      isUsed: () => false,
      setCopy: (id, copy) => store.patch(id, { copy }),
      isOn: () => it.on,
      allowed: (commands) => commands.filter((c) => it.allowed.includes(c)),
      branch: async () => it.branch,
      unsaved: (files) => files.filter((f) => it.unsaved.includes(f)),
      say: (text, _session, undo) => void said.push({ text, ...(undo !== undefined && { undo }) }),
      problem: (text) => assert.fail(text),
      command: (command, cwd) => {
        ran.push(`${command} in ${path.basename(path.dirname(cwd))}`);
        return { done: Promise.resolve(it.outcomes.shift() ?? { state: 'passed', output: '' }), stop() {} };
      },
    });
  const orchestra = open();
  t.after(() => orchestra.dispose());
  const look = async () => {
    orchestra.look();
    await orchestra.settled();
  };
  const runOf = (title: string) => store.read(ids.get(title)!)!;
  return {
    ...r,
    ...{ orchestra, open, store, said, asked, ran, it, look, runOf, save },
    begin: (...all: Job[]) => orchestra.start(all, 'copilot', 's1', () => {}),
    /** The job gets its copy, and its agents begin. */
    async works(title: string) {
      const { copy, cwd } = await r.copies.make(r.folder, runOf(title).id, orchestra.made());
      save({ ...runOf(title), state: 'working', copy, cwd });
      return cwd;
    },
    async done(title: string, change: Partial<Run> = {}) {
      save({ ...runOf(title), at: 0, state: 'done', ended: Date.now(), ...change });
      await look();
    },
    /** The lead that was asked last has done it. */
    async solved(summary = 'Kept both.') {
      const { id } = asked.at(-1)!;
      save({ ...store.read(id)!, state: 'done', summary, ended: Date.now() });
      await look();
    },
    read: (file: string) => fs.readFileSync(path.join(r.folder, file), 'utf8'),
  };
}

const failed = (output: string): Outcome => ({ state: 'failed', problem: 'exit code 1', output });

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
    assert.equal(j.orchestra.canUndo(j.said[0].undo!), true);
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
    assert.match(j.said[0].text, /^“Login” is done and in your project\. 1 file changed, nothing is committed\. The workflow has no command that checks it/);
    j.write(j.folder, 'a.txt', 'ONE more\ntwo\nthree\n');
    await assert.rejects(j.orchestra.undo(j.said[0].undo!), /were changed since then: app\/a\.txt\. Nothing was undone/);
    assert.equal(j.read('a.txt'), 'ONE more\ntwo\nthree\n');
    assert.equal(j.orchestra.canUndo(j.said[0].undo!), true);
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
    assert.match(
      j.said.at(-1)!.text,
      /are done and in your project\. 1 file changed.*Nobody checked the combined result.*this line is gone, so look whether that is right:\napp\/a\.txt: run npm start$/s,
    );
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
    assert.match(j.asked[0].next!.note, /ran `npm test`\. It failed: exit code 1[\s\S]*one is not defined[\s\S]*and not the check/);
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
    assert.match(j.said[0].text, /Orchestrator is off, so you bring the results into your project yourself/);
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
