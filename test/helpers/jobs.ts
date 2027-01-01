import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import { Orchestra, type Job } from '@antiphon/core/runs/orchestra';
import { RunStore } from '@antiphon/core/runs/store';
import type { Outcome } from '@antiphon/core/runs/stepHooks';
import type { Run, RunJob } from '@antiphon/shared/runs/api';
import { git, repository } from './copies';

// Jobs that a chat handed over, with real copies of a real project. The agents are played by the test.

export const job = (title: string, more: Partial<Job> = {}): Job => ({ workflow: 'fix', title, request: `Please do: ${title}`, ...more });

export function jobs(t: TestContext, o: { hooks?: string[]; onFail?: 'fix' | 'note' } = {}) {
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
    used: '',
    /** A file that the commands write. */
    leaves: '',
    /** What went wrong. */
    problems: [] as string[],
    expected: [] as string[],
    /** How long a command runs, in milliseconds. */
    takes: 0,
    /** What else happens while a command runs. */
    during: (_cwd: string): void => {},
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
          const steps = [{ title: 'Work', agents: ['dev'], ...(o.hooks && { hooks: o.hooks.map((command) => ({ command, onFail: o.onFail ?? ('fix' as const) })) }) }];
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
      isUsed: (id) => it.used === id,
      working: () => {},
      setCopy: (id, copy) => store.patch(id, { copy }),
      isOn: () => it.on,
      allowed: (commands) => commands.filter((c) => it.allowed.includes(c)),
      branch: async () => it.branch,
      unsaved: (files) => files.filter((f) => it.unsaved.includes(f)),
      say: (text, _session, undo) => void said.push({ text, ...(undo !== undefined && { undo }) }),
      problem: (text) => it.problems.push(text),
      command: (command, cwd) => {
        ran.push(`${command} in ${path.basename(path.dirname(cwd))}`);
        if (it.leaves) fs.writeFileSync(path.join(cwd, it.leaves), 'x\n');
        it.during(cwd);
        const end: Outcome = it.outcomes.shift() ?? { state: 'passed', output: '' };
        return { done: new Promise((done) => setTimeout(() => done(end), it.takes)), stop() {} };
      },
    });
  const orchestra = open();
  t.after(() => {
    orchestra.dispose();
    assert.deepEqual(it.problems, it.expected, 'nothing else went wrong');
  });
  const look = async () => {
    orchestra.look();
    await orchestra.settled();
  };
  const runOf = (title: string) => store.read(ids.get(title)!)!;
  return {
    ...r,
    ...{ orchestra, open, store, said, asked, ran, it, look, runOf, save },
    begin: (...all: Job[]) => orchestra.start(all, 'copilot', 'auto', 's1', () => {}),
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

export const failed = (output: string): Outcome => ({ state: 'failed', problem: 'exit code 1', output });

/** Two jobs are handed over, each makes a file, and the first one is done. */
export const two = async (j: ReturnType<typeof jobs>) => {
  await j.begin(job('A'), job('B'));
  for (const title of ['A', 'B']) j.write(await j.works(title), `of-${title}.txt`, `${title}\n`);
  await j.done('A');
};
/** Those of these files that are in the project. */
export const inProject = (j: ReturnType<typeof jobs>, ...files: string[]) => files.filter((f) => fs.existsSync(path.join(j.folder, f)));
/** Something happens while the next command runs. */
export const once = (j: ReturnType<typeof jobs>, what: (cwd: string) => void) =>
  (j.it.during = (cwd) => {
    j.it.during = () => {};
    what(cwd);
  });
