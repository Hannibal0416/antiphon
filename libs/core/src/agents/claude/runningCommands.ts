import type { ToolOutput } from '@antiphon/shared/types';

/** A shell command that is still running. */
interface RunningCommand {
  toolId: string;
  background: boolean;
  timer?: NodeJS.Timeout;
}

export interface CommandText {
  output: string;
  truncated: boolean;
}

/** Follows shell commands and reports what they print, every second if it changed. */
export class RunningCommands {
  /** By Claude Code's ID for the task, which differs from the tool call's. */
  private readonly running = new Map<string, RunningCommand>();

  constructor(
    private readonly read: (taskId: string) => Promise<CommandText | undefined>,
    private readonly report: (output: ToolOutput) => void,
  ) {}

  started(taskId: string, toolId: string, background: boolean): void {
    this.running.set(taskId, { toolId, background });
    void this.poll(taskId, '');
  }

  movedToBackground(taskId: string): void {
    const c = this.running.get(taskId);
    if (c) c.background = true;
  }

  inBackground(toolId: string): boolean {
    return [...this.running.values()].some((c) => c.toolId === toolId && c.background);
  }

  taskIds(toolId: string): string[] {
    return [...this.running].filter(([, c]) => c.toolId === toolId).map(([taskId]) => taskId);
  }

  ended(taskId: string, done: NonNullable<ToolOutput['done']>): void {
    const c = this.forget(taskId);
    if (c?.background) void this.read(taskId).then((text) => this.finish(c, done, text));
    // Otherwise its result follows.
  }

  /** Claude Code is gone, so nothing more can be read. */
  allStopped(): void {
    for (const taskId of [...this.running.keys()]) {
      const c = this.forget(taskId);
      if (c?.background) this.finish(c, 'stopped');
    }
  }

  private forget(taskId: string): RunningCommand | undefined {
    const c = this.running.get(taskId);
    this.running.delete(taskId);
    clearTimeout(c?.timer);
    return c;
  }

  private finish(c: RunningCommand, done: ToolOutput['done'], text?: CommandText): void {
    this.report({ id: c.toolId, text: text?.output ?? '', truncated: !!text?.truncated, background: true, done });
  }

  private async poll(taskId: string, last: string): Promise<void> {
    const out = await this.read(taskId);
    const c = this.running.get(taskId);
    if (!c) return; // it ended meanwhile
    const text = out?.output ?? '';
    const now = `${c.background}${text}`;
    if (now !== last) this.report({ id: c.toolId, text, truncated: !!out?.truncated, background: c.background });
    c.timer = setTimeout(() => void this.poll(taskId, now), 1000);
  }
}
