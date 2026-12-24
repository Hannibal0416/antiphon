import * as fs from 'node:fs';
import * as path from 'node:path';

/** A plugin that was installed with /plugin in Claude Code. */
export interface Plugin {
  /** Its agents and commands are called "name:agent". */
  name: string;
  dir: string;
}

/** Plugins installed in Claude Code that are turned on for this project. */
export function installedPlugins(configDir: string, cwd: string): Plugin[] {
  const file = readJson(path.join(configDir, 'plugins', 'installed_plugins.json')) as
    | { plugins?: Record<string, { scope?: string; installPath?: string; projectPath?: string }[]> }
    | undefined;
  // The most specific settings file that mentions a plugin decides.
  const enabled: Record<string, unknown> = {};
  for (const f of [path.join(configDir, 'settings.json'), ...['settings.json', 'settings.local.json'].map((n) => path.join(cwd, '.claude', n))]) {
    Object.assign(enabled, (readJson(f) as { enabledPlugins?: object } | undefined)?.enabledPlugins);
  }
  return Object.entries(file?.plugins ?? {}).flatMap(([id, installs]) => {
    if (enabled[id] !== true || !Array.isArray(installs)) return [];
    const use = installs.find((i) => i.projectPath === cwd) ?? installs.find((i) => !i.projectPath);
    const found = use?.installPath ? manifest(use.installPath) : undefined;
    return found ? [found] : [];
  });
}

function manifest(dir: string): Plugin | undefined {
  const m = readJson(path.join(dir, '.claude-plugin', 'plugin.json')) as { name?: unknown } | undefined;
  if (typeof m?.name !== 'string') return undefined;
  return { name: m.name, dir };
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}
