import * as fs from 'node:fs';
import * as path from 'node:path';
import { tilde } from '@antiphon/core/util';
import type { RecentProject } from '@antiphon/shared/desk/messages';

/** The name of each project: its folder, and with the one around it if another one has the same. */
export function namesOf(folders: string[]): string[] {
  const names = folders.map((f) => path.basename(f) || f);
  return folders.map((folder, i) => (names.some((n, j) => j !== i && n.toLowerCase() === names[i].toLowerCase()) ? path.join(path.basename(path.dirname(folder)), names[i]) : names[i]));
}

export const recentOf = (folders: string[]): RecentProject[] => {
  const names = namesOf(folders);
  return folders.map((folder, i) => ({ folder, name: names[i], path: tilde(folder) }));
};

/** The folder as it is on the disk, so that a link to a project is the same project. Undefined if there is none. */
export function realFolder(folder: string): string | undefined {
  try {
    const real = fs.realpathSync.native(folder);
    return fs.statSync(real).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

/** Nothing in it can run, such as in a project that was just made. */
export function isEmpty(folder: string): boolean {
  try {
    return fs.readdirSync(folder).every((name) => name === '.DS_Store');
  } catch {
    return false;
  }
}

const some = (n: number, what: string) => (n ? [`${n} ${what}${n > 1 ? 's' : ''}`] : []);

/** What in a project could run by itself or tell an agent what to do, for the question whether the user trusts it. */
export function brings(folder: string): string[] {
  const has = (...parts: string[]) => fs.existsSync(path.join(folder, ...parts));
  const files = (...parts: string[]) => {
    try {
      return fs.readdirSync(path.join(folder, ...parts), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.')).length;
    } catch {
      return 0;
    }
  };
  const hooks = ['.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json', '.grok/hooks.json'].reduce((n, file) => n + hooksIn(path.join(folder, file)), 0);
  return [
    ...some(hooks, 'hook'),
    ...some(files('.claude', 'commands'), 'command'),
    ...some(files('.claude', 'agents') + files('.agents', 'agents'), 'sub-agent'),
    ...(has('.claude', 'skills') || has('.agents', 'skills') ? ['skills'] : []),
    ...(has('.mcp.json') ? ['tool servers (.mcp.json)'] : []),
  ];
}

function hooksIn(file: string): number {
  try {
    const { hooks } = JSON.parse(fs.readFileSync(file, 'utf8')) as { hooks?: Record<string, { hooks?: unknown[] }[]> };
    return Object.values(hooks ?? {})
      .flat()
      .reduce((n, h) => n + (h?.hooks?.length ?? 0), 0);
  } catch {
    return 0;
  }
}
