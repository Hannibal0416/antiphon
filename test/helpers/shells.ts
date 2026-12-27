import { spawn } from 'node:child_process';
import type { TestContext } from 'node:test';
import type { ToolInfo } from '@antiphon/core/agents/acp/protocol';
import { Shells, type ShellRules } from '@antiphon/core/agents/acp/shells';
import type { ToolOutput } from '@antiphon/shared/types';

export const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
export async function until(done: () => unknown, ms = 8000): Promise<void> {
  for (const end = Date.now() + ms; !done(); await tick()) if (Date.now() > end) throw new Error('took too long');
}

export function shells(rules?: ShellRules) {
  const seen: ToolOutput[] = [];
  const told: string[] = [];
  const s = new Shells({ rules: () => rules, pid: () => process.pid, report: (o) => seen.push(o), changed: () => {}, tell: (text) => told.push(text), waits: () => false });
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
