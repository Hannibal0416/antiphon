import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Program } from '@antiphon/core/agents/common/agent';

const LOOK_MS = 500;
export const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** A file that the Mac opens in the terminal of the user. Only they can read it, and it deletes itself first, because a program can need a key. */
function script(lines: string[]): { file: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-'));
  const file = path.join(dir, 'Antiphon.command');
  fs.writeFileSync(file, ['#!/bin/zsh', `rm -f ${quote(file)}`, 'clear', ...lines, ''].join('\n'), { mode: 0o700 });
  return { file, dir };
}

/** Runs a program in a window of the terminal. Ends when the program does, or when the user closes the window. */
export async function runInTerminal(name: string, { file, args, env }: Program, o: { folder: string; open(file: string): PromiseLike<void> }): Promise<void> {
  const changed = Object.keys(env).filter((k) => /^\w+$/.test(k) && env[k] !== undefined && env[k] !== process.env[k]);
  // The terminal has the user's own environment, which is where ours comes from. Only the path has to be the same for sure.
  const set = [...new Set(['PATH', ...changed])].flatMap((k) => (env[k] === undefined ? [] : `export ${k}=${quote(env[k])}`));
  const gone = Object.keys(process.env).filter((k) => /^\w+$/.test(k) && env[k] === undefined);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-'));
  const done = path.join(dir, 'done');
  const it = script([
    `trap ${quote(`touch ${quote(done)}`)} EXIT HUP INT TERM`,
    `cd ${quote(o.folder)}`,
    ...set,
    ...(gone.length ? [`unset ${gone.join(' ')}`] : []),
    `echo ${quote(name)}`,
    [file, ...args].map(quote).join(' '),
    'code=$?',
    // Otherwise what it says would be gone at once in a terminal that closes the window.
    'if [ $code -eq 0 ]; then echo; echo "Done. You can close this window."; else echo; echo "It ended with an error. You can close this window."; fi',
  ]);
  try {
    await o.open(it.file);
    while (!fs.existsSync(done)) await new Promise((r) => setTimeout(r, LOOK_MS));
  } finally {
    for (const d of [dir, it.dir]) fs.rmSync(d, { recursive: true, force: true });
  }
}

/** Runs a command in a window of the terminal that stays open. */
export async function typeInTerminal(command: string, o: { folder: string; open(file: string): PromiseLike<void> }): Promise<void> {
  const { file } = script([`cd ${quote(o.folder)}`, `echo ${quote(`$ ${command}`)}`, command, 'exec "$SHELL" -l']);
  await o.open(file);
}
