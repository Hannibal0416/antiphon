import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TeamSettings, TeamValue } from '@antiphon/shared/workflows/api';
import { checkInside, isLink, writeWhole } from './files';
import { SCOPES, TEAM_PLUGIN, THRESHOLD, allKeys, findKey, valueProblem, type TeamScope } from '@antiphon/shared/workflows/teamKeys';

type Data = Record<string, unknown>;
/** The plugin reads the user's file from ~/.claude, also when Claude Code uses another config folder. */
export interface TeamPlaces {
  home: string;
  cwd: string;
}

export function teamFile({ home, cwd }: TeamPlaces, scope: TeamScope): string {
  const folder = path.resolve(scope === 'user' ? home : cwd, '.claude', 'dev-may-cry');
  return path.join(folder, ...(scope === 'local' ? ['local'] : []), `${TEAM_PLUGIN}.json`);
}

export function readTeam(places: TeamPlaces, scope: TeamScope): TeamSettings {
  const files = SCOPES.map((s) => ({ scope: s, data: readForMerge(teamFile(places, s)) }));
  const defaults: Data = {};
  // One number for all models only counts when a file says so.
  for (const k of allKeys()) if (k.key !== THRESHOLD) put(defaults, k.key, k.fallback);

  const upTo = (n: number) => files.slice(0, n).reduce((all, f) => merge(all, f.data), defaults);
  const values = upTo(files.length);
  const here = upTo(SCOPES.indexOf(scope) + 1);
  const own = files.find((f) => f.scope === scope)!.data;
  const settings: Record<string, TeamValue> = {};
  for (const { key } of allKeys()) {
    const value = get(here, key);
    if (value === undefined || isObject(value)) continue;
    settings[key] = { value, from: 'default' };
    for (const f of files) {
      if (get(f.data, key) === undefined) continue;
      if (SCOPES.indexOf(f.scope) <= SCOPES.indexOf(scope)) settings[key].from = f.scope;
      else settings[key].overriddenBy = f.scope;
    }
  }
  return {
    plugin: TEAM_PLUGIN,
    scope,
    file: teamFile(places, scope),
    files: files.filter((f) => Object.keys(f.data).length).map((f) => ({ scope: f.scope, file: teamFile(places, f.scope) })),
    values,
    own: allKeys()
      .map((k) => k.key)
      .filter((key) => get(own, key) !== undefined && !isObject(get(own, key))),
    settings,
  };
}

/** Sets one value in the file of a scope, or removes it. Everything else in the file stays. */
export function setTeamValue(places: TeamPlaces, scope: TeamScope, key: string, value: unknown): TeamSettings {
  if (!SCOPES.includes(scope)) throw new Error(`unknown place ${String(scope)}`);
  const known = findKey(key);
  if (!known) throw new Error(`unknown setting ${key}`);
  const problem = value === undefined ? undefined : valueProblem(known, value);
  if (problem) throw new Error(problem);

  const file = teamFile(places, scope);
  if (scope !== 'user') checkInside(path.resolve(places.cwd), file);
  if (isLink(file)) throw new Error(`${file} is a link to another file. Change that file instead.`);
  const data = readToChange(file);
  if (value === undefined) {
    if (get(data, key) === undefined) return readTeam(places, scope);
    remove(data, key);
  } else put(data, key, value);
  writeWhole(file, `${JSON.stringify(data, null, 2)}\n`);
  if (scope === 'local') keepOutOfGit(path.dirname(file));
  return readTeam(places, scope);
}

/** This checkout's settings are personal. */
function keepOutOfGit(dir: string): void {
  const file = path.join(dir, '.gitignore');
  if (!fs.existsSync(file) && !isLink(file)) fs.writeFileSync(file, '*\n');
}

/** Like the plugin itself: a file that can't be read is skipped. */
function readForMerge(file: string): Data {
  try {
    const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isObject(data) ? data : {};
  } catch {
    return {};
  }
}

function readToChange(file: string): Data {
  if (!fs.existsSync(file)) return {};
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // reported below
  }
  if (!isObject(data)) throw new Error(`${file} is not a JSON object. Fix it by hand first.`);
  return data;
}

/** Objects are merged key by key, anything else is replaced; the same as in the plugin. */
function merge(a: Data, b: Data): Data {
  const all = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const old = all[k];
    all[k] = isObject(old) && isObject(v) ? merge(old, v) : v;
  }
  return all;
}

function get(data: Data, key: string): unknown {
  return key.split('.').reduce<unknown>((at, part) => (isObject(at) && Object.hasOwn(at, part) ? at[part] : undefined), data);
}

function put(data: Data, key: string, value: unknown): void {
  const [group, name] = key.split('.');
  if (!name) data[group] = value;
  else {
    if (data[group] !== undefined && !isObject(data[group])) throw new Error(`"${group}" is a single value in this file. Reset it first.`);
    data[group] = { ...(data[group] as Data | undefined), [name]: value };
  }
}

function remove(data: Data, key: string): void {
  const [group, name] = key.split('.');
  if (name) delete (data[group] as Data)[name];
  if (!name || !Object.keys(data[group] as Data).length) delete data[group];
}

const isObject = (v: unknown): v is Data => typeof v === 'object' && v !== null && !Array.isArray(v);
