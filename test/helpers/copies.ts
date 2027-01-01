import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import { Copies } from '@antiphon/core/runs/copies';

export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd, encoding: 'utf8' });

/** A repository whose project is in a folder of it, with an agent that isn't committed. */
export function repository(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'copies-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'my repo');
  const folder = path.join(repo, 'app');
  fs.mkdirSync(path.join(folder, '.claude/agents'), { recursive: true });
  const write = (root: string, file: string, text: string | Buffer) => fs.writeFileSync(path.join(root, file), text);
  write(folder, 'a.txt', 'one\ntwo\nthree\n');
  write(folder, 'old.txt', 'old\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'x');
  write(folder, '.claude/agents/qa.md', 'qa');
  return { dir, repo, folder, write, copies: new Copies(path.join(dir, 'copies')) };
}
