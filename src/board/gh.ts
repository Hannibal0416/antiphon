import { execFile } from 'node:child_process';
import { toolEnv } from '../config';

export interface Ran {
  /** ENOENT if the program isn't there, "timeout" if it took too long, otherwise the exit code. */
  code: number | string;
  stdout: string;
  stderr: string;
}
/** Runs `gh` with `input` on its standard input. Never rejects. */
export type RunGh = (args: string[], input: string) => Promise<Ran>;

export function run(program: string, args: string[], o: { env: NodeJS.ProcessEnv; cwd?: string; input?: string; /** The output is bytes, one in each character. */ bytes?: boolean; ms?: number }): Promise<Ran> {
  return new Promise((resolve) => {
    const child = execFile(
      program,
      args,
      { env: o.env, cwd: o.cwd, timeout: o.ms ?? 30_000, maxBuffer: 64 * 1024 * 1024, encoding: o.bytes ? 'latin1' : 'utf8' },
      (err, stdout, stderr) => resolve({ code: err ? (err.killed ? 'timeout' : (err.code ?? 1)) : 0, stdout, stderr }),
    );
    child.stdin?.on('error', () => {}); // it never started; the callback says so
    child.stdin?.end(o.input ?? '');
  });
}

export const runGh: RunGh = (args, input) => run('gh', args, { env: { ...toolEnv(), GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, input });
export const runGit = async (cwd: string, args: string[]): Promise<string> => (await run('git', args, { env: toolEnv(), cwd })).stdout.trim();
