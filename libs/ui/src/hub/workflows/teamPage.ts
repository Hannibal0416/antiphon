import type { TeamSettings, TeamValue } from '@antiphon/shared/workflows/api';
import { GROUPS, ROLES, SCOPES, THRESHOLD, findKey, valueProblem, type TeamKey, type TeamScope } from '@antiphon/shared/workflows/teamKeys';
import { button, make } from '../../elements';
import { EFFORT_NAMES } from '../otherAgents';
import { capital, select, trackToggle } from './parts';

const SCOPE_NAMES: Record<TeamScope, string> = { user: 'You, in all projects', project: 'This project', local: 'This checkout only' };
const FROM: Record<TeamValue['from'], string> = { default: 'default', user: 'from your settings', project: 'from the project', local: 'from this checkout' };

export interface TeamHost {
  /** Back to looking at it. */
  done(): void;
  /** Makes a workflow of the user's own from it. */
  copy(): void;
  /** Whether its work goes on the project's board, in this project. */
  track: boolean;
  setTrack(on: boolean): void;
  chooseScope(scope: TeamScope): void;
  /** Undefined removes the value from this scope. */
  set(key: string, value: unknown): void;
  openFile(file: string): void;
}

/** Below the team when it is only looked at: where its models and limits are kept. */
export function savedIn(t: TeamSettings, openFile: (file: string) => void): HTMLElement[] {
  if (!t.files.length) return [make('p', 'hint', "Settings: the plugin's defaults. Press Edit to change them.")];
  const lines = t.files.map(({ scope, file }) => {
    const el = make('p', 'hint fileLine', `Settings for ${SCOPE_NAMES[scope].replace('You', 'you').replace('This', 'this')}: ${file}`);
    const open = button('Open file', 'icon', () => openFile(file));
    open.dataset.key = `settings.${scope}`;
    el.append(open);
    return el;
  });
  if (lines.length > 1) lines.push(make('p', 'hint', 'If they differ, the lowest one in this list wins.'));
  return lines;
}

/** The settings of the plugin's own team. Each one is saved as soon as it is changed. */
export function drawTeam(t: TeamSettings, host: TeamHost): HTMLElement[] {
  const head = make('div', 'teamHead');
  head.append(make('h2', '', 'OpenSpec team'), make('span', 'dim', `Plugin ${t.plugin}`));
  const bar = make('div', 'toolbar');
  const copy = button('Make my own copy', 'secondary', () => host.copy());
  copy.dataset.key = 'tool.copy';
  const done = button('Done', '', () => host.done());
  done.dataset.key = 'tool.done';
  bar.append(done, copy);
  const note = make('p', 'hint', 'Each setting is saved as soon as you change it. The steps belong to the plugin: to add or change steps, make your own copy.');

  const scopes = make('div', 'scopes');
  scopes.setAttribute('role', 'group');
  scopes.setAttribute('aria-label', 'For whom');
  for (const s of SCOPES) {
    const b = button(SCOPE_NAMES[s], 'secondary', () => host.chooseScope(s));
    b.dataset.key = `scope.${s}`;
    b.setAttribute('aria-pressed', String(s === t.scope));
    scopes.append(b);
  }
  const file = make('p', 'hint fileLine', t.file);
  if (t.own.length) {
    const open = button('Open file', 'icon', () => host.openFile(t.file));
    file.append(open);
  }

  const roles = make('div', 'roles');
  for (const r of ROLES) {
    const row = make('div', 'role');
    const who = make('div', 'roleName');
    who.append(make('strong', '', r.who), make('span', 'dim', r.does));
    row.append(who, setting(t, `models.${r.id}`, host), setting(t, `efforts.${r.id}`, host));
    roles.append(row);
  }
  const groups = GROUPS.map((g) => {
    const el = make('section', 'teamGroup');
    el.append(make('h3', '', g.title));
    if (g.hint) el.append(make('p', 'hint', g.hint));
    // The file may have one number for every model instead.
    const one = t.settings[THRESHOLD] ? g.keys.filter((k) => k.key.startsWith(`${THRESHOLD}.`)) : [];
    if (one.length) el.append(labelled(t, findKey(THRESHOLD)!, host));
    el.append(...g.keys.filter((k) => !one.includes(k)).map((k) => labelled(t, k, host)));
    return el;
  });
  const track = trackToggle(host.track, (on) => host.setTrack(on));
  return [head, bar, note, track, make('h3', '', 'Settings for'), scopes, file, make('h3', '', 'Model and effort of each role'), roles, ...groups];
}

function labelled(t: TeamSettings, k: TeamKey, host: TeamHost): HTMLElement {
  const row = make('div', 'teamRow');
  const label = make('div', 'teamLabel');
  label.append(make('span', '', k.label));
  if (k.hint) label.append(make('p', 'hint', k.hint));
  row.append(label, setting(t, k.key, host));
  return row;
}

function setting(t: TeamSettings, key: string, host: TeamHost): HTMLElement {
  const k = findKey(key)!;
  const v = t.settings[key] ?? { value: k.fallback, from: 'default' };
  const el = make('div', 'setting');
  const input = control(k, v.value, (value) => host.set(key, value));
  input.dataset.key = key;
  input.setAttribute('aria-label', k.label);
  el.append(input);
  const about = make('div', 'about hint');
  const own = t.own.includes(key);
  about.append(make('span', own ? 'own' : '', own ? 'set here' : FROM[v.from]));
  if (own) {
    const reset = button('Reset', 'link', () => host.set(key, undefined));
    reset.setAttribute('aria-label', `Reset ${k.label}`);
    reset.dataset.key = `${key}.reset`;
    about.append(reset);
  }
  if (valueProblem(k, v.value)) about.append(make('span', 'warn', `not valid, so the default is used: ${String(k.fallback)}`));
  if (v.overriddenBy) about.append(make('span', 'warn', v.overriddenBy === 'local' ? 'this checkout sets its own' : 'this project sets its own'));
  el.append(about);
  return el;
}

function control(k: TeamKey, value: unknown, set: (value: unknown) => void): HTMLElement {
  if (k.kind === 'choice') {
    const options = k.options.map((o): [string, string] => [o, k.key.startsWith('efforts.') || k.key.endsWith('.effort') ? (EFFORT_NAMES[o] ?? "The model's own") : capital(o)]);
    if (!k.options.includes(value as string)) options.push([String(value), String(value)]);
    return select('', options, String(value), set);
  }
  if (k.kind === 'lines') {
    const area = make('textarea', '');
    area.rows = 2;
    area.value = Array.isArray(value) ? value.join('\n') : String(value);
    area.addEventListener('change', () =>
      set(
        area.value
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
      ),
    );
    return area;
  }
  const input = make('input', '');
  if (k.kind === 'switch') {
    input.type = 'checkbox';
    input.checked = value === true;
    input.addEventListener('change', () => set(input.checked));
    return input;
  }
  input.type = k.kind === 'number' ? 'number' : 'text';
  if (k.kind === 'number') [input.min, input.max] = [String(k.min), String(k.max)];
  input.value = String(value);
  input.addEventListener('change', () => set(k.kind === 'number' ? Number(input.value) : input.value.trim()));
  return input;
}
