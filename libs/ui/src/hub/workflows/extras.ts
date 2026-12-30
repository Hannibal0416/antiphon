import type { SkillInfo } from '@antiphon/shared/library/api';
import type { Member, OnFail, Step, StepHook } from '@antiphon/shared/workflows/api';
import * as edit from '@antiphon/shared/workflows/edit';
import { button, make } from '../../elements';
import type { BuilderHost } from './builder';
import { field, numberInput, option, select, textInput } from './parts';

/** What agents use and what runs after them, with the same fields in the cards and beside the blocks. */

export interface SkillGroup {
  title: string;
  skills: { ref: string; description: string }[];
}

/** What agents know it by. */
export const skillRef = (s: Pick<SkillInfo, 'name' | 'plugin'>) => (s.plugin ? `${s.plugin}:${s.name}` : s.name);

/** By where they can be used, like the agents. */
export function skillGroups(skills: SkillInfo[]): SkillGroup[] {
  const seen = new Set<string>();
  const own = skills.flatMap((s) => {
    const ref = skillRef(s);
    if (seen.has(ref)) return [];
    seen.add(ref);
    return [{ ref, description: s.description, source: s.source, plugin: s.plugin ?? '' }];
  });
  const plugins = [...new Set(own.filter((s) => s.source === 'plugin').map((s) => s.plugin))];
  return [
    { title: 'In this project', skills: own.filter((s) => s.source === 'project') },
    { title: 'Personal, in all projects', skills: own.filter((s) => s.source === 'user') },
    ...plugins.map((p) => ({ title: `From the plugin ${p}`, skills: own.filter((s) => s.source === 'plugin' && s.plugin === p) })),
  ].filter((g) => g.skills.length);
}

export const isKnownSkill = (skills: SkillInfo[] | undefined, ref: string) => !skills || skills.some((s) => skillRef(s) === ref);

/** The skills of an agent in this workflow, and a menu to add one. Those in its own file are only named. */
export function skillsField(host: BuilderHost, s: Step, m: Member, index: number): HTMLElement {
  const el = make('div', 'extras');
  const own = edit.fileOf(m.agent, host.agents())?.skills ?? [];
  const here = m.skills ?? [];
  const set = (skills: string[]) => host.change(edit.changeMember(host.workflow(), s.id, index, { skills: skills.length ? skills : undefined }));
  el.append(make('span', 'extrasTitle', 'Skills in this workflow'));
  for (const ref of here) {
    const row = make('div', 'extra');
    row.append(make('strong', '', ref));
    if (!isKnownSkill(host.skills(), ref)) row.append(make('span', 'warn', 'not found'));
    row.append(remove(`${s.id}.${index}.skill.${ref}`, `Remove the skill ${ref}`, () => set(here.filter((x) => x !== ref))));
    el.append(row);
  }
  const add = select(`${s.id}.${index}.skills`, [['', here.length ? '+ Another skill' : '+ Add a skill']], '', (ref) => {
    if (ref) set([...here, ref]);
  });
  add.setAttribute('aria-label', `Add a skill to ${m.agent || 'this agent'}`);
  const free = skillGroups(host.skills() ?? [])
    .map((g) => ({ ...g, skills: g.skills.filter((x) => !here.includes(x.ref) && !own.includes(x.ref)) }))
    .filter((g) => g.skills.length);
  for (const g of free) {
    const group = make('optgroup', '');
    group.label = g.title;
    group.append(...g.skills.map((x) => option(x.ref, x.ref)));
    add.append(group);
  }
  if (free.length) el.append(add);
  else if (!here.length) el.append(make('p', 'hint', 'There are no skills to add. You can make some on the Skills page.'));
  if (own.length) el.append(make('p', 'hint', `It always has these, from its own file: ${own.join(', ')}.`));
  return el;
}

const ON_FAIL: [OnFail, string][] = [
  ['fix', 'the step fixes it'],
  ['ask', 'ask me'],
  ['note', 'go on'],
];
export const onFailText = (h: StepHook) => (h.onFail === 'fix' ? `if it fails, fix it, up to ${h.maxRounds ?? edit.FIX_ROUNDS}×` : h.onFail === 'ask' ? 'if it fails, ask me' : 'if it fails, go on');

export const ABOUT_HOOKS = 'Antiphon runs it itself, each time the agents of the step are done. It asks you once before a command runs for the first time.';

/** The settings of one command. */
export function hookFields(host: BuilderHost, s: Step, h: StepHook, i: number): HTMLElement[] {
  const change = (c: Partial<StepHook>, draw = false) => host.change(edit.changeHook(host.workflow(), s.id, i, c), draw);
  const key = `${s.id}.hook${i}`;
  const command = textInput(`${key}.command`, h.command, 'npm test', (v) => change({ command: v }));
  command.spellcheck = false;
  command.classList.add('command');
  const fails = select(`${key}.onFail`, ON_FAIL, h.onFail, (v) => change({ onFail: v as OnFail, maxRounds: v === 'fix' ? (h.maxRounds ?? edit.FIX_ROUNDS) : undefined }, true));
  const row = make('div', 'blockFields');
  row.append(field('Command', command), field('If it fails', fails));
  if (h.onFail === 'fix')
    row.append(
      field(
        'At most, in rounds',
        numberInput(`${key}.rounds`, h.maxRounds ?? edit.FIX_ROUNDS, edit.MAX_ROUNDS, (maxRounds) => change({ maxRounds })),
      ),
    );
  return [row];
}

/** All commands of a step, for the cards. */
export function hooksField(host: BuilderHost, s: Step): HTMLElement {
  const el = make('div', 'extras hooks');
  const hooks = s.hooks ?? [];
  if (hooks.length) el.append(make('span', 'extrasTitle', 'After this step, run'));
  hooks.forEach((h, i) => {
    const row = make('div', 'extra');
    row.append(
      ...hookFields(host, s, h, i),
      remove(`${s.id}.hook${i}.remove`, `Remove the command ${h.command || i + 1}`, () => host.change(edit.removeHook(host.workflow(), s.id, i))),
    );
    el.append(row);
  });
  el.append(addHook(host, s));
  if (hooks.length) el.append(make('p', 'hint', ABOUT_HOOKS));
  return el;
}

export function addHook(host: BuilderHost, s: Step): HTMLElement {
  const add = button(s.hooks?.length ? '+ Another command' : '+ Run a command after this step', 'secondary', () => host.change(edit.addHook(host.workflow(), s.id)));
  add.dataset.key = `${s.id}.addHook`;
  return add;
}

function remove(key: string, label: string, run: () => void): HTMLElement {
  const b = button('×', 'icon', run);
  b.dataset.key = key;
  b.title = label;
  b.setAttribute('aria-label', label);
  return b;
}
