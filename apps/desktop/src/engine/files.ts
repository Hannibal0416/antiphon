import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { toolEnv } from '@antiphon/core/config';
import type { ProjectFile } from '@antiphon/core/host';

const MAX_FILES = 5000;
const BUILT = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'target', '.venv']);
/** Repositories in a repository. */
const MOST_INSIDE = 3;

/**
 * Files that a user may want to add to a message, without what is built or downloaded. With `built`, a folder with
 * a name like dist is only left out if git ignores it, or if there is no git.
 */
export async function projectFiles(folder: string, { most = MAX_FILES, built = false } = {}): Promise<ProjectFile[]> {
  const left = built ? new Set(['node_modules', '.git']) : BUILT;
  const names = (await fromGit(folder))?.filter((name) => !name.split('/').some((part) => left.has(part))) ?? walk(folder, most);
  return names.slice(0, most).map((name) => ({ file: path.join(folder, name), shown: name }));
}

/** Undefined if the folder isn't in a repository. Git knows what the project ignores. */
async function fromGit(folder: string, inside = 0): Promise<string[] | undefined> {
  // The settings of a repository can name a program that git runs for this, and an agent could have written them.
  // -s gives the kind of those that it knows, and -t puts a sign before each.
  const args = ['-c', 'core.fsmonitor=false', 'ls-files', '-s', '-t', '--cached', '--others', '--exclude-standard', '-z'];
  const out = await new Promise<string | undefined>((resolve) => {
    execFile('git', args, { cwd: folder, env: toolEnv(), maxBuffer: 64 * 1024 * 1024 }, (err, text) => resolve(err ? undefined : text));
  });
  if (out === undefined) return undefined;
  const known = new Set<string>();
  const others: string[] = [];
  const repositories: string[] = [];
  for (const line of out.split('\0')) {
    if (!line) continue;
    if (line.startsWith('?')) {
      const name = line.slice(2);
      if (name.endsWith('/')) repositories.push(name.slice(0, -1));
      else others.push(name);
    } else {
      const name = line.slice(line.indexOf('\t') + 1);
      if (line.startsWith('160000', 2)) repositories.push(name);
      else known.add(name);
    }
  }
  // It is deleted, but git wasn't told yet. A link can lead to a folder.
  const names = [...known, ...others].filter((name) => isFile(path.join(folder, name)));
  for (const name of inside < MOST_INSIDE ? repositories : []) {
    // One that isn't loaded has nothing of its own, and git would answer with the files around it.
    if (!fs.existsSync(path.join(folder, name, '.git'))) continue;
    for (const file of (await fromGit(path.join(folder, name), inside + 1)) ?? []) names.push(`${name}/${file}`);
  }
  return names;
}

/** Also at the end of a link. */
function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function walk(folder: string, most: number): string[] {
  const found: string[] = [];
  const look = [''];
  for (const dir of look) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(path.join(folder, dir), { withFileTypes: true });
    } catch {
      // Not ours to read.
    }
    for (const e of entries) {
      const name = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory() && !BUILT.has(e.name)) look.push(name);
      else if ((e.isFile() || (e.isSymbolicLink() && isFile(path.join(folder, name)))) && found.push(name) >= most) return found;
    }
  }
  return found;
}
