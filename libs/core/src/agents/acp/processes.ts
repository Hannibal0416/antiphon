import { execFile } from 'node:child_process';
import * as path from 'node:path';

export interface Process {
  pid: number;
  parent: number;
  /** When it was started, to the second. With `pid`, it tells it apart from a later one with the same number. */
  since: number;
  /** With what it was started, as `ps` shows it. This changes when a shell turns into the last program that it runs. */
  line: string;
}

/** macOS pads the start with spaces, which don't belong to the line after it. */
const LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\d{4})\s+(.*)$/;

/** All that run now, the oldest first. */
export async function processes(): Promise<Process[]> {
  const began = Date.now();
  let own: number | undefined;
  const text = await new Promise<string>((resolve, reject) => {
    const ps = execFile('ps', ['-axww', '-o', 'pid=,ppid=,stat=,lstart=,command='], { maxBuffer: 50_000_000, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
    own = ps.pid;
  });
  const all = text.split('\n').flatMap((l) => {
    const m = LINE.exec(l);
    return m ? [{ pid: Number(m[1]), parent: Number(m[2]), ended: m[3].startsWith('Z'), since: Date.parse(`${m[4]} UTC`), line: m[5] }] : [];
  });
  // The system can count from a clock that was off when it started, and be wrong by seconds. `ps` itself shows by how much.
  const ps = all.find((p) => p.pid === own);
  const off = ps ? began - ps.since : 0;
  return all
    .filter((p) => p !== ps && !p.ended)
    .map(({ pid, parent, since, line }): Process => ({ pid, parent, since: since + off, line }))
    .sort((a, b) => a.since - b.since || a.pid - b.pid);
}

/** All that a program started, and what those started. */
export function startedBy(all: Process[], pid: number): Process[] {
  const found = new Set([pid]);
  // One can be listed before what started it, if both began in the same second.
  for (let before = 0; before !== found.size;) {
    before = found.size;
    for (const p of all) if (found.has(p.parent)) found.add(p.pid);
  }
  return all.filter((p) => p.pid !== pid && found.has(p.pid));
}

/** The start is only known to about a second. */
const isSame = (a: Process, b: Process) => a.pid === b.pid && Math.abs(a.since - b.since) <= 2000;
/** The same process as it is now, if it still runs. */
export const now = (all: Process[], p: Process): Process | undefined => all.find((x) => isSame(x, p));

/** `ps` shows line breaks and other letters than plain ones in its own way, which differs between systems. */
const words = (text: string) =>
  text
    .replace(/\\\d{3}|\\[nrt]|[^!-~]|\?/g, ' ')
    .split(' ')
    .filter(Boolean);
/** Without what only the shell reads, and without folders. */
const loose = (text: string) => words(text.replace(/['"`;&|()\\]/g, ' ').replace(/\bnpx\b/g, 'npm exec')).map((w) => (w.startsWith('-') ? w : path.basename(w).toLowerCase()));

/** The most words that both have one after the other. */
function shared(a: string[], b: string[]): number {
  let most = 0;
  a.forEach((_, i) =>
    b.forEach((__, j) => {
      let n = 0;
      while (i + n < a.length && a[i + n] === b[j + n]) n++;
      if (a.slice(i, i + n).some((w) => !w.startsWith('-'))) most = Math.max(most, n);
    }),
  );
  return most;
}

/**
 * How sure it is that a process runs a shell command: 0 = it is another one; 1 = it can be the program into which the
 * shell has turned, as `sleep 9` for `cd x && sleep 9`; 2 = the whole command is in it.
 */
export function runs(line: string, command: string): 0 | 1 | 2 {
  const [there, wanted] = [words(line), words(command)];
  if (!wanted.length) return 0;
  // Quotes that a shell or a sandbox puts around it stay on its first and last word.
  const bare = (w: string | undefined) => w?.replace(/^['"]+|['"]+$/g, '');
  if (there.some((_, i) => wanted.every((w, j) => there[i + j] === w || ((j === 0 || j === wanted.length - 1) && bare(there[i + j]) === bare(w))))) return 2;
  const [program, ...given] = loose(line);
  const all = loose(command);
  if (!given.length) return all.includes(program) ? 1 : 0;
  // What it is given says more than its name, which can be that of an interpreter.
  return shared(given, all) * 2 >= given.length ? 1 : 0;
}

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};
/** Cheaper than asking for all. */
export const mayRun = (p: Process) => running(p.pid);

const send = (to: Process[], signal: NodeJS.Signals) => {
  for (const { pid } of to) {
    try {
      process.kill(pid, signal);
    } catch {
      // It has ended already.
    }
  }
};

/** Stops a process and all that it started, and makes sure of it a moment later. */
export function stopTree(all: Process[], top: Process, wait = 3000): void {
  const tree = [top, ...startedBy(all, top.pid)];
  send(tree, 'SIGTERM');
  const again = async () => {
    if (!tree.some(mayRun)) return;
    // By now, another process can have the number of one of them.
    const later = await processes();
    send(
      tree.flatMap((p) => now(later, p) ?? []),
      'SIGKILL',
    );
  };
  setTimeout(() => void again().catch(() => {}), wait).unref();
}
