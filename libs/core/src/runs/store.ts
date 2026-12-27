import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isOnlyNotice } from '../agents/common/notes';
import { RUN_STATES, type ListedRun, type Run } from '@antiphon/shared/runs/api';

const CHANGED_AFTER_MS = 150;
const isLive = (run: Run) => run.state === 'queued' || run.state === 'working' || run.state === 'waiting';

/** All runs of all projects, each in a file of its own, so that several windows can write at the same time. */
export class RunStore {
  constructor(private readonly dir: string) {}

  save(run: Run): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.file(run.id);
    const { pid: _pid, ...rest } = run;
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(isLive(run) ? { ...rest, pid: process.pid } : rest));
    fs.renameSync(`${file}.tmp`, file); // never half a file for another window
  }

  /** Adds something to a run that is no longer followed, unless it was deleted. */
  patch(id: string, change: Partial<Run>): void {
    const run = this.read(id);
    if (run) this.save({ ...run, ...change });
  }

  /** `isHere` knows the ones this window works on. */
  list(folder: string, isHere: (id: string) => boolean): ListedRun[] {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      // nothing was saved yet
    }
    return names
      .flatMap((name) => (name.endsWith('.json') ? (this.read(name.slice(0, -5)) ?? []) : []))
      .map((run): ListedRun => {
        const live = !isLive(run) ? undefined : isHere(run.id) ? 'here' : isElsewhere(run) ? 'elsewhere' : undefined;
        // Its window was closed before it could say so.
        return { ...run, state: isLive(run) && !live ? 'suspended' : run.state, live, thisProject: run.folder === folder };
      })
      .sort((a, b) => b.started - a.started);
  }

  delete(id: string): void {
    fs.rmSync(this.file(id), { force: true });
  }

  /** Calls `changed` after changes, also those of other windows. */
  watch(changed: () => void): { dispose(): void } {
    fs.mkdirSync(this.dir, { recursive: true });
    let timer: NodeJS.Timeout | undefined;
    const watcher = fs.watch(this.dir, () => {
      clearTimeout(timer);
      timer = setTimeout(changed, CHANGED_AFTER_MS);
    });
    watcher.on('error', () => watcher.close());
    return {
      dispose() {
        clearTimeout(timer);
        watcher.close();
      },
    };
  }

  private file(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new Error('there is no such run');
    return path.join(this.dir, `${id}.json`);
  }

  read(id: string): Run | undefined {
    try {
      const run = JSON.parse(fs.readFileSync(this.file(id), 'utf8')) as Run;
      if (run.id !== id || !RUN_STATES.includes(run.state) || !Array.isArray(run.steps) || !Array.isArray(run.agents)) return undefined;
      // Earlier versions kept these.
      return { ...run, agents: run.agents.map((a) => (a.report && isOnlyNotice(a.report) ? { ...a, report: undefined } : a)) };
    } catch {
      return undefined; // deleted just now, or broken
    }
  }
}

function isElsewhere(run: Run): boolean {
  // After a restart of the computer, the number may belong to another program.
  if (!run.pid || run.pid === process.pid || run.updated < Date.now() - os.uptime() * 1000) return false;
  try {
    process.kill(run.pid, 0); // only asks whether it is there
    return true;
  } catch {
    return false;
  }
}
