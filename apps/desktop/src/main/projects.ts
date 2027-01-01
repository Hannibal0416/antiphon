import * as fs from 'node:fs';
import * as path from 'node:path';
import { tilde } from '@antiphon/core/util';
import type { RecentProject } from '@antiphon/shared/desk/messages';
import type { Kept } from './desk';
import type { JsonFile } from './files';

/** The name of each project: its folder, and with the one around it if another one has the same. */
export function namesOf(folders: string[]): string[] {
  const names = folders.map((f) => path.basename(f) || f);
  return folders.map((folder, i) => (names.some((n, j) => j !== i && n.toLowerCase() === names[i].toLowerCase()) ? path.join(path.basename(path.dirname(folder)), names[i]) : names[i]));
}

/** Where a project is. Without a laptop, it is on this one. */
export interface Place {
  laptop?: string;
  folder: string;
}
/** A project as our files know it: its folder, which begins with a slash, and in front of that the laptop if it is another one. */
export const keyOf = ({ laptop, folder }: Place): string => (laptop ? `${laptop}:${folder}` : folder);
export function whereIs(key: string): Place {
  const [, laptop, folder] = /^([\w-]+):(\/.*)$/s.exec(key) ?? [];
  return laptop ? { laptop, folder } : { folder: key };
}

/** The same with the other laptop in it, for those that are there. */
export function shownNames(keys: string[], macOf: (laptop: string) => string): string[] {
  const places = keys.map(whereIs);
  return places.map(({ laptop, folder }) => {
    const next = places.filter((p) => p.laptop === laptop).map((p) => p.folder);
    const name = namesOf(next)[next.indexOf(folder)];
    return laptop ? `${name} on ${macOf(laptop)}` : name;
  });
}

/** The home folder of another Mac can have another name. */
export const shownPath = ({ laptop, folder }: Place): string => (laptop ? folder.replace(/^\/Users\/[^/]+(?=\/|$)/, '~') : tilde(folder));

export const recentOf = (keys: string[], macOf: (laptop: string) => string = () => ''): RecentProject[] => {
  const names = shownNames(keys, macOf);
  return keys.map((key, i) => ({ folder: key, name: names[i], path: shownPath(whereIs(key)) }));
};

const MAX_RECENT = 20;

/** Which folders of this laptop the user trusts, and which projects they had open. */
export class Folders {
  constructor(private readonly kept: JsonFile<Kept>) {}

  /** Nothing in it could do anything, or the user said so before. */
  isTrusted(folder: string): boolean {
    return this.kept.now.trusted.includes(folder) || isEmpty(folder);
  }

  trust(folder: string): void {
    const { trusted } = this.kept.now;
    if (!trusted.includes(folder)) this.kept.change({ trusted: [...trusted, folder] });
  }

  /** The user opened this one just now. */
  used(key: string): void {
    this.kept.change({ recent: [key, ...this.kept.now.recent.filter((k) => k !== key)].slice(0, MAX_RECENT) });
  }
}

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
  // They can have comments, so they are only searched.
  const opencode = ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc'].map((file) => textOf(path.join(folder, file))).join('\n');
  const plugins = /"plugins?"\s*:\s*\[\s*[^\]\s]/.test(opencode);
  const servers = [...(has('.mcp.json') ? ['.mcp.json'] : []), ...(/"mcp"\s*:\s*\{\s*[^}\s]/.test(opencode) ? ['opencode.json'] : []), ...(has('.pi', 'mcp.json') ? ['.pi/mcp.json'] : [])];
  const extensions = has('.pi', 'extensions') || /"(?:packages|extensions)"\s*:\s*\[\s*[^\]\s]/.test(textOf(path.join(folder, '.pi', 'settings.json')));
  return [
    ...some(hooks, 'hook'),
    ...(plugins || has('.opencode', 'plugins') || has('.opencode', 'plugin') ? ['plugins of OpenCode'] : []),
    ...(extensions ? ['extensions of Pi'] : []),
    ...some(files('.claude', 'commands') + files('.pi', 'prompts'), 'command'),
    ...some(files('.claude', 'agents') + files('.agents', 'agents') + files('.pi', 'agents'), 'sub-agent'),
    ...(has('.claude', 'skills') || has('.agents', 'skills') || has('.pi', 'skills') ? ['skills'] : []),
    ...(servers.length ? [`tool servers (${servers.join(', ')})`] : []),
  ];
}

function textOf(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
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
