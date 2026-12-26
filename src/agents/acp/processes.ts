import { execFile } from 'node:child_process';

export interface Process {
  pid: number;
  parent: number;
  /** With what it was started, as `ps` shows it. */
  line: string;
}

/** `ps` shows line breaks and other letters than plain ones in its own way, which differs between systems. */
const plain = (text: string) => text.replace(/\\\d{3}|\\[nrt]|[^!-~]|\?/g, '');

/** All that a program started, and what those started, oldest first. */
export async function startedBy(pid: number): Promise<Process[]> {
  const text = await new Promise<string>((resolve, reject) =>
    execFile('ps', ['-axww', '-o', 'pid=,ppid=,command='], { maxBuffer: 50_000_000 }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
  );
  const all = text.split('\n').flatMap((l): Process[] => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    return m ? [{ pid: Number(m[1]), parent: Number(m[2]), line: m[3] }] : [];
  });
  return below(all, pid);
}

function below(all: Process[], pid: number): Process[] {
  return all.filter((p) => p.parent === pid).flatMap((p) => [p, ...below(all, p.pid)]);
}

/** The outermost process of each running copy of a shell command, oldest first. */
export function running(all: Process[], command: string): Process[] {
  const wanted = plain(command);
  if (!wanted) return [];
  const fits = all.filter((p) => plain(p.line).includes(wanted));
  // The agent itself can have been started with it, as part of something longer; what counts is the shell.
  return fits.filter((p) => !fits.some((other) => other.pid === p.parent));
}

/** Stops a process and all that it started, and makes sure of it a moment later. */
export function stopTree(all: Process[], top: Process, wait = 3000): void {
  const pids = [top, ...below(all, top.pid)].map((p) => p.pid);
  const signal = (name: NodeJS.Signals) => {
    for (const pid of pids) {
      try {
        process.kill(pid, name);
      } catch {
        // It has ended already.
      }
    }
  };
  signal('SIGTERM');
  setTimeout(() => signal('SIGKILL'), wait).unref();
}
