import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { toolEnv } from '@antiphon/core/config';
import type { ProjectFile } from '@antiphon/core/host';

const MAX_FILES = 5000;
const BUILT = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'target', '.venv']);

/** Files that a user may want to add to a message, without what is built or downloaded. */
export async function projectFiles(folder: string, most = MAX_FILES): Promise<ProjectFile[]> {
  const names = (await fromGit(folder)) ?? walk(folder, most);
  return names.slice(0, most).map((name) => ({ file: path.join(folder, name), shown: name }));
}

/** Undefined if the folder isn't in a repository. Git knows what the project ignores. */
function fromGit(folder: string): Promise<string[] | undefined> {
  return new Promise((resolve) => {
    execFile('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: folder, env: toolEnv(), maxBuffer: 64 * 1024 * 1024 }, (err, out) =>
      resolve(err ? undefined : [...new Set(out.split('\0'))].filter((name) => name && !name.split('/').some((part) => BUILT.has(part)) && fs.existsSync(path.join(folder, name)))),
    );
  });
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
      else if (e.isFile() && found.push(name) >= most) return found;
    }
  }
  return found;
}
