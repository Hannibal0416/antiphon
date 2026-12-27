import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Program } from '@antiphon/core/agents/common/agent';

/** Runs a program in a terminal of its own, which closes when it has succeeded and stays open if it failed. */
export function runInTerminal(name: string, { file, args, env }: Program): Promise<void> {
  const terminal = vscode.window.createTerminal({ name, shellPath: onPath(file, env), shellArgs: args, env: changes(env) });
  terminal.show();
  return new Promise((resolve) => {
    const closed = vscode.window.onDidCloseTerminal((t) => {
      if (t !== terminal) return;
      closed.dispose();
      resolve();
    });
  });
}

/** Terminals start from VS Code's own environment, so only the differences are given; null removes a variable. */
export function changes(env: NodeJS.ProcessEnv): Record<string, string | null> {
  const all = new Set([...Object.keys(process.env), ...Object.keys(env)]);
  return Object.fromEntries([...all].filter((k) => env[k] !== process.env[k]).map((k) => [k, env[k] ?? null]));
}

function onPath(file: string, env: NodeJS.ProcessEnv): string {
  if (file.includes('/')) return file;
  const found = (env.PATH ?? '')
    .split(':')
    .map((dir) => path.join(dir, file))
    .find((f) => fs.existsSync(f));
  if (!found) throw new Error(`${file} is not installed`);
  return found;
}
