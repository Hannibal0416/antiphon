import { spawn } from 'node:child_process';
import type { TestContext } from 'node:test';
import type { ToolInfo } from '@antiphon/core/agents/acp/protocol';
import { Shells, type ShellRules } from '@antiphon/core/agents/acp/shells';
import type { ToolOutput } from '@antiphon/shared/types';

export const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
export async function until(done: () => unknown, ms = 8000): Promise<void> {
  for (const end = Date.now() + ms; !done(); await tick()) if (Date.now() > end) throw new Error('took too long');
}

/** `pid` is the agent's. */
export function shells(rules?: ShellRules, pid = process.pid) {
  const seen: ToolOutput[] = [];
  const told: string[] = [];
  const s = new Shells({ rules: () => rules, pid: () => pid, report: (o) => seen.push(o), changed: () => {}, tell: (text) => told.push(text), waits: () => false });
  const call = (id: string, command: string): ToolInfo => ({ toolCallId: id, kind: 'execute', rawInput: { command } });
  return { s, seen, told, call };
}

/** As an agent does it. */
export async function runs(t: TestContext, command: string) {
  const child = spawn('/bin/bash', ['-c', command], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  await tick(100);
  return child;
}

/** A program of its own that runs the command, for a test in which the `ps` of `Shells` must not count as started by the agent. */
export async function agentThatRuns(t: TestContext, command: string): Promise<number> {
  // A group of its own, so that the command ends with it.
  const agent = spawn('/bin/bash', ['-c', `${command} & wait`], { stdio: 'ignore', detached: true });
  t.after(() => process.kill(-agent.pid!, 'SIGKILL'));
  await tick(100);
  return agent.pid!;
}
