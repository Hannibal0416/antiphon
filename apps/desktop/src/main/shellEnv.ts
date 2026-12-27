import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as os from 'node:os';

const MAX_MS = 10_000;

/** What the program that started this one left behind, such as VS Code if an agent there opened the app. Its windows would be taken for ours. */
export function withoutOthers(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^(?:VSCODE_|ELECTRON_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|NODE_OPTIONS$|TERM_PROGRAM)/.test(name)));
}

/**
 * The environment of the user's own terminal. An app that is opened from the Dock doesn't have it, and without its PATH
 * the agents aren't found. What the shell says while it starts is left out.
 */
export function shellEnv(env = process.env, shell = env.SHELL || os.userInfo().shell || '/bin/zsh'): Promise<NodeJS.ProcessEnv> {
  const mark = randomUUID();
  return new Promise((resolve) => {
    // Some set up their PATH only in a shell that someone types into, hence "-i".
    const child = execFile(shell, ['-ilc', `printf '%s' ${mark}; /usr/bin/env -0; printf '%s' ${mark}`], { env, timeout: MAX_MS, maxBuffer: 16 * 1024 * 1024 }, (_, out) => {
      const [, text] = out.split(mark);
      const found = Object.fromEntries((text ?? '').split('\0').flatMap((line) => (line.includes('=') ? [[line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]] : [])));
      // Without an answer, it stays as it is.
      resolve(withoutOthers(found.PATH ? { ...env, ...found } : env));
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end();
  });
}
