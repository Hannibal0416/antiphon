import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type { InstalledApp } from '@antiphon/shared/mcp/api';
import { isServerName } from '@antiphon/shared/workflows/edit';
import { readJson, sharedDir, withLock, writeJson } from '../live/files';

/** An app of this Mac that agents of workflows may use. Workflows only have its name, in the same list as MCP servers. */
export interface UsableApp {
  /** As in a workflow, such as "perplexity". */
  name: string;
  /** What macOS knows it by, such as "ai.perplexity.macv3". */
  id: string;
  title: string;
}

/** Not in mcp.json: a window from before this would drop what it doesn't know there. */
const file = () => sharedDir('apps.json');

/**
 * Apps through which an agent could run commands, change what it may do, or read passwords, without a question to the user.
 * The beginning of their ids, in lower case.
 */
const REFUSED = [
  // Terminals, and apps that have one or run scripts
  ...[
    'com.apple.terminal',
    'com.googlecode.iterm2',
    'dev.warp.',
    'com.mitchellh.ghostty',
    'net.kovidgoyal.kitty',
    'org.alacritty',
    'io.alacritty',
    'com.github.wez.wezterm',
    'co.zeit.hyper',
    'org.tabby',
  ],
  ...['com.microsoft.vscode', 'com.vscodium', 'com.todesktop.230313mzl4w4u92', 'com.exafunction.windsurf', 'dev.zed.', 'com.jetbrains.', 'com.google.android.studio', 'com.apple.dt.'],
  ...['com.apple.scripteditor', 'com.apple.automator', 'com.apple.shortcuts', 'com.apple.finder'],
  // The Mac itself, and other computers
  ...['com.apple.systempreferences', 'com.apple.systemsettings', 'com.apple.activitymonitor', 'com.apple.diskutility', 'com.apple.screensharing', 'com.apple.migrateassistant', 'com.trycua.'],
  // Passwords
  ...[
    'com.apple.keychainaccess',
    'com.apple.passwords',
    'com.1password.',
    'com.agilebits.',
    'com.bitwarden.',
    'com.lastpass.',
    'com.dashlane.',
    'org.keepassxc.',
    'com.hicknhacksoftware.macpass',
    'me.proton.pass',
  ],
  // Antiphon, whose buttons give permissions
  'io.github.hannibal0416.antiphon',
];
export const isRefused = (id: string): boolean => REFUSED.some((r) => id.toLowerCase().startsWith(r));

const isBundleId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9-]+(\.[A-Za-z0-9_-]+)+$/.test(id);

/** Anything may have written the file, so an entry only counts if it could have been made here. */
export function usableApps(): UsableApp[] {
  const list = readJson<unknown>(file());
  return Array.isArray(list) ? list.filter((a) => typeof a?.name === 'string' && isServerName(a.name) && isBundleId(a.id) && !isRefused(a.id) && typeof a.title === 'string') : [];
}

const PLACES = () => ['/Applications', '/Applications/Utilities', path.join(os.homedir(), 'Applications'), '/System/Applications', '/System/Applications/Utilities'];

/** Those that the user can choose from, by their names. */
export function installedApps(places = PLACES()): InstalledApp[] {
  const found = places.flatMap((dir) => {
    try {
      return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.app') && !f.startsWith('.'))
        .map((f) => ({ title: f.slice(0, -'.app'.length), path: path.join(dir, f) }));
    } catch {
      return []; // not every Mac has all of them
    }
  });
  return found.sort((a, b) => a.title.localeCompare(b.title));
}

async function idOf(app: string): Promise<string> {
  const { stdout } = await promisify(execFile)('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')]).catch(() => ({ stdout: '' }));
  return stdout.trim();
}

/** A name for workflows, such as "microsoft-word". */
function nameFor(title: string, taken: string[]): string {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 20)
      .replace(/^-+|-+$/g, '') || 'app';
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!taken.includes(name)) return name;
  }
}

/**
 * Keeps an app that the user chose. `name` is the one that a workflow from somebody else already has for it. `servers` are the
 * names that MCP servers have.
 */
export async function addApp(chosen: string, name: string | undefined, servers: string[], places?: string[], readId = idOf): Promise<UsableApp> {
  const app = installedApps(places).find((a) => a.path === chosen);
  if (!app) throw new Error('this app is not in the Applications folder');
  const id = await readId(app.path);
  if (!isBundleId(id)) throw new Error(`${app.title} can't be used: it does not say what macOS calls it`);
  if (isRefused(id)) throw new Error(`${app.title} can't be used: through it, an agent could run commands, change settings or read passwords without asking you`);
  if (name !== undefined && (!isServerName(name) || servers.includes(name))) throw new Error(`the name ${name} can't be used`);
  fs.mkdirSync(sharedDir(), { recursive: true });
  return withLock(file(), () => {
    const list = usableApps();
    const there = list.find((a) => a.id === id && (name === undefined || a.name === name));
    if (there) return there;
    const made = { name: name ?? nameFor(app.title, [...servers, ...list.map((a) => a.name)]), id, title: app.title };
    writeJson(file(), [...list.filter((a) => a.name !== made.name), made]);
    return made;
  });
}

export function removeApp(name: string): void {
  if (!usableApps().some((a) => a.name === name)) return;
  withLock(file(), () =>
    writeJson(
      file(),
      usableApps().filter((a) => a.name !== name),
    ),
  );
}
