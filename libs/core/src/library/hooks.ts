import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse } from 'yaml';
import { parseFrontmatter } from '@antiphon/shared/library/frontmatter';
import { checkInside, writeWhole } from '../workflows/files';
import type { HookGroup, HookInfo, HookPlace } from '@antiphon/shared/library/api';
import { hooksIn, matcherOf, pluginHooks, readJson, runOf } from './hookFiles';
import { listSkills } from './skills';
import { listAgents, loadedPlugins, type Places } from './store';

type Json = Record<string, unknown>;

/** The settings file that holds the hooks of a place. */
export function hooksFile(places: Pick<Places, 'cwd' | 'configDir'>, place: HookPlace): string {
  if (place === 'user') return path.resolve(places.configDir, 'settings.json');
  return path.resolve(places.cwd, '.claude', place === 'local' ? 'settings.local.json' : 'settings.json');
}

/** Where new hooks can go. With the home folder open, the project's file is the personal one. */
export function hookPlaces(places: Places): HookPlace[] {
  return hooksFile(places, 'project') === hooksFile(places, 'user') ? ['user', 'local'] : ['project', 'local', 'user'];
}

/** Every hook that Claude Code knows, by where it comes from. The user's own places are there even if empty. */
export function listHooks(places: Places): HookGroup[] {
  const own = hookPlaces(places).map((source): HookGroup => {
    const file = hooksFile(places, source);
    const settings = readJson(file) as Json | undefined;
    const problem = settings || !fs.existsSync(file) ? undefined : "This file can't be read as JSON, so Claude Code ignores all of it.";
    return { source, file, hooks: hooksIn(settings?.hooks, file), problem, off: settings?.disableAllHooks === true };
  });
  const inside = [
    // Claude Code ignores hooks in the agents of plugins, and the others don't know Claude's.
    ...listAgents(places).flatMap((a) => (a.source === 'plugin' || (a.by && a.by.agent !== 'claude') ? [] : hooksInSettings(a.extra, a.file, `agent ${a.ref}`))),
    ...listSkills(places).flatMap((s) => hooksInSettings(s.settings, s.file, `skill ${s.plugin ? `${s.plugin}:` : ''}${s.name}`)),
  ];
  const plugins = loadedPlugins(places).flatMap((p): HookGroup[] => {
    const hooks = pluginHooks(p.dir);
    return hooks.length ? [{ source: 'plugin', plugin: p.name, hooks }] : [];
  });
  return [...own, ...(inside.length ? [{ source: 'inside' as const, hooks: inside }] : []), ...plugins];
}

/** Hooks between the --- lines of an agent or a skill. They only run while it works. */
function hooksInSettings(text: string, file: string, owner: string): HookInfo[] {
  const entry = parseFrontmatter(`---\n${text}\n---`).entries.find((e) => e.key === 'hooks');
  if (!entry) return [];
  try {
    return hooksIn((parse(entry.lines.join('\n')) as Json).hooks, file).map((h) => ({ ...h, owner }));
  } catch {
    return []; // Claude Code can't read it either
  }
}

export function addHook(places: Places, p: { place: HookPlace; event: string; matcher: string; command: string }): void {
  const command = p.command.trim();
  const matcher = p.matcher.trim();
  if (!command) throw new Error('it needs a command to run');
  if (!/^[A-Z][A-Za-z]+$/.test(p.event)) throw new Error('choose when it runs');
  change(places, p.place, (hooks) => {
    const groups = (hooks[p.event] ??= []) as Json[];
    if (!Array.isArray(groups)) throw new Error(`the hooks for ${p.event} in this file are not a list`);
    const hook = { type: 'command', command };
    const group = groups.find((g) => matcherOf(g) === matcher && Array.isArray(g?.hooks));
    if (group) (group.hooks as Json[]).push(hook);
    else groups.push({ ...(matcher && { matcher }), hooks: [hook] });
  });
}

/** Only from the user's own settings; other hooks belong to a plugin, an agent or a skill. */
export function removeHook(places: Places, p: { place: HookPlace; event: string; matcher: string; run: string }): void {
  change(places, p.place, (hooks) => {
    const groups = Array.isArray(hooks[p.event]) ? (hooks[p.event] as Json[]) : [];
    for (const group of groups) {
      if (matcherOf(group) !== p.matcher || !Array.isArray(group?.hooks)) continue;
      const at = (group.hooks as Json[]).findIndex((h) => runOf(h) === p.run);
      if (at < 0) continue;
      group.hooks.splice(at, 1);
      if (!group.hooks.length) groups.splice(groups.indexOf(group), 1);
      if (!groups.length) delete hooks[p.event];
      return;
    }
    throw new Error('this hook no longer exists');
  });
}

/** Changes the hooks in a settings file; everything else in it stays. */
function change(places: Places, place: HookPlace, edit: (hooks: Json) => void): void {
  // The place comes from the page.
  if (!hookPlaces(places).includes(place)) throw new Error("hooks can't be saved there");
  const file = hooksFile(places, place);
  if (place !== 'user') checkInside(path.resolve(places.cwd), file);
  const there = fs.existsSync(file);
  const text = there ? fs.readFileSync(file, 'utf8') : '';
  let settings: Json = {};
  if (text.trim()) {
    try {
      settings = JSON.parse(text) as Json;
    } catch {
      throw new Error(`${file} is not valid JSON. Open the file and correct it first`);
    }
  }
  const isMap = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isMap(settings) || (settings.hooks !== undefined && !isMap(settings.hooks))) throw new Error(`the hooks in ${file} can't be read`);
  const hooks = (settings.hooks ??= {}) as Json;
  edit(hooks);
  if (!Object.keys(hooks).length) delete settings.hooks;
  const indent = /^[ \t]+/m.exec(text)?.[0] ?? '  ';
  // The user may keep their settings elsewhere through a link.
  writeWhole(there ? fs.realpathSync(file) : file, `${JSON.stringify(settings, null, indent)}\n`);
}
