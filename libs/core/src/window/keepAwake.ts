import { spawn, type ChildProcess } from 'node:child_process';
import type { ListedRun } from '@antiphon/shared/runs/api';
import { runningHere } from '../runs/closing';
import { SOON_MS } from '../runs/runNotices';
import { errMessage } from '../util';

/** What the user chose in `antiphon.keepAwake`. */
export type KeepAwakeWhen = 'off' | 'workflows' | 'always';

/**
 * After the last workflow, the Mac stays awake for so long. It may sleep the moment it is let go, if nobody has touched it
 * for hours, and the news still has to reach the chat app and the phone. A run that failed at a limit is looked at by then too.
 */
const LINGER_MS = 3 * 60_000;
/** One that ends by itself, as when the user stops all of them in a terminal, is started again, but not without end. */
const AGAIN_MS = 5000;
const MOST_STARTS = 5;
/** One that ran for so long was not broken. */
const WORKED_MS = 60_000;

/** The program of macOS that keeps it awake. Tests put another one here. */
export const caffeinate = { file: process.platform === 'darwin' ? '/usr/bin/caffeinate' : undefined };

/** `-i`: only against the sleep that comes by itself, on battery too, and the screen may turn off. `-w`: until this process ends. */
export const awakeUntil = (pid: number): string[] => ['-i', '-w', String(pid)];

/** Whether one of the runs needs the Mac now. One that waits for a limit of days lets it sleep meanwhile. */
export const needMac = (runs: ListedRun[], now = Date.now()): boolean => runningHere(runs).some((r) => r.limitUntil === undefined || r.limitUntil - now <= SOON_MS);

export interface KeepAwakeOptions {
  when(): KeepAwakeWhen;
  /** Whether a workflow runs in this window. Only asked if the answer counts. */
  working(): boolean;
  problem(text: string): void;
  /** Instead of the times above, for the tests. */
  linger?: number;
  again?: number;
}

/**
 * Keeps the Mac from going to sleep by itself while the user wants that. The screen still turns off and locks. It is a
 * wish that macOS forgets with the program that has it, so no setting of the Mac is changed, and nothing stays behind:
 * the program watches this process (`-w`) and ends with it, also after a crash. Each window has one of its own, because
 * several don't disturb each other. Nothing here can keep a MacBook awake once its lid is closed.
 */
export class KeepAwake {
  private proc: ChildProcess | undefined;
  private lingering: NodeJS.Timeout | undefined;
  private again: NodeJS.Timeout | undefined;
  private starts = 0;
  private gone = false;

  constructor(private readonly o: KeepAwakeOptions) {}

  /** Whenever the setting or the runs may have changed. */
  look(): void {
    if (this.gone || !caffeinate.file) return;
    const when = this.o.when();
    if (when === 'always' || (when === 'workflows' && this.o.working())) {
      clearTimeout(this.lingering);
      this.lingering = undefined;
      this.start(caffeinate.file);
    } else if (when === 'workflows' && this.isOn) {
      this.lingering ??= setTimeout(() => this.stop(), this.o.linger ?? LINGER_MS);
      this.lingering.unref?.();
    } else {
      this.stop();
    }
  }

  dispose(): void {
    this.gone = true;
    this.stop();
  }

  /** It runs, or is about to be started again. */
  private get isOn(): boolean {
    return !!this.proc || !!this.again;
  }

  private start(file: string): void {
    if (this.isOn || this.starts >= MOST_STARTS) return;
    this.starts++;
    const began = Date.now();
    let proc: ChildProcess;
    try {
      proc = spawn(file, awakeUntil(process.pid), { stdio: 'ignore' });
    } catch (err) {
      // Node throws some errors instead of telling them, as when the Mac of a company forbids the program.
      return this.ended(began, errMessage(err));
    }
    proc.unref();
    this.proc = proc;
    // It can tell an error and its end. One that was stopped here is no news either.
    const over = (why: string) => this.proc === proc && this.ended(began, why);
    proc.on('error', (err) => over(errMessage(err)));
    proc.on('exit', (code, signal) => over(`caffeinate ended (${signal ?? code})`));
  }

  /** It ended by itself, or never began. */
  private ended(began: number, why: string): void {
    this.proc = undefined;
    if (Date.now() - began >= WORKED_MS) this.starts = 0;
    if (this.starts >= MOST_STARTS) return this.o.problem(`Your Mac can’t be kept awake: ${why}`);
    this.again = setTimeout(() => {
      this.again = undefined;
      this.look();
    }, this.o.again ?? AGAIN_MS);
    this.again.unref?.();
  }

  private stop(): void {
    clearTimeout(this.lingering);
    clearTimeout(this.again);
    this.lingering = this.again = undefined;
    this.starts = 0;
    const { proc } = this;
    this.proc = undefined;
    proc?.kill();
  }
}
