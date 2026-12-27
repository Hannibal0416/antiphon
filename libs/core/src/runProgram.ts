import { execFile } from 'node:child_process';
import type { Program } from './agents/common/agent';

/** Runs a program to its end and returns what it printed, also if it failed. Undefined if it isn't installed. */
export function runProgram({ file, args, env }: Program): Promise<{ output: string } | undefined> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { env, timeout: 20_000 }, (err, stdout) => {
      if (err?.code === 'ENOENT') resolve(undefined);
      else if (err?.killed) reject(new Error(`${file} took too long to answer`));
      else if (err && !stdout.trim()) reject(new Error(err.message.trim()));
      else resolve({ output: stdout });
    });
  });
}
