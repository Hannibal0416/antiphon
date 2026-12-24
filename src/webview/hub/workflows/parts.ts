import type { AgentInfo } from '../../../library/api';
import { HELPER_AGENTS, type AgentId, type RunsWith } from '../../../agents/common/abilities';
import type { Member } from '../../../workflows/api';
import { BUILT_IN } from '../../../workflows/edit';
import { make } from '../../elements';
import { byHint, fillModels, helperChoices, nameOf } from '../otherAgents';

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const el = make('label', 'field');
  el.append(make('span', '', label), control);
  if (hint) el.append(make('p', 'hint', hint));
  return el;
}

/** `key` identifies a control, to put the focus back after drawing again. */
export function textInput(key: string, value: string, placeholder: string, typed: (value: string) => void): HTMLInputElement {
  const el = make('input', '');
  el.type = 'text';
  return prepare(el, key, value, placeholder, typed);
}

export function textArea(key: string, value: string, placeholder: string, rows: number, typed: (value: string) => void): HTMLTextAreaElement {
  const el = make('textarea', '');
  el.rows = rows;
  return prepare(el, key, value, placeholder, typed);
}

function prepare<T extends HTMLInputElement | HTMLTextAreaElement>(el: T, key: string, value: string, placeholder: string, typed: (value: string) => void): T {
  el.dataset.key = key;
  el.value = value;
  el.placeholder = placeholder;
  el.addEventListener('input', () => typed(el.value));
  return el;
}

export function select(key: string, options: [value: string, label: string][], value: string, picked: (value: string) => void): HTMLSelectElement {
  const el = make('select', '');
  el.dataset.key = key;
  el.append(...options.map(([v, label]) => option(v, label)));
  el.value = value;
  el.addEventListener('change', () => picked(el.value));
  return el;
}

/** The same switch for every workflow. */
export const trackToggle = (on: boolean, picked: (on: boolean) => void): HTMLElement =>
  toggle('track', 'Track on the board', "Each request gets a card on this project's board. It moves by itself and has the plan, the steps, the result and the files.", on, picked);

/** A checkbox with its label behind it. */
export function toggle(key: string, label: string, hint: string, on: boolean, picked: (on: boolean) => void): HTMLElement {
  const el = make('label', 'toggle');
  const box = make('input', '');
  box.type = 'checkbox';
  box.dataset.key = key;
  box.checked = on;
  box.addEventListener('change', () => picked(box.checked));
  const text = make('span', '');
  text.append(label, make('span', 'hint', hint));
  el.append(box, text);
  return el;
}

/** Which coding agent does the work of a member. `file` is what the agent's own file says. Nothing if there is no other than the lead. */
export function byField(key: string, by: AgentId | undefined, file: RunsWith | undefined, picked: (by: AgentId | undefined) => void): HTMLElement[] {
  const others = helperChoices(by);
  if (!others.length) return [];
  const own = file ? `As in its file (${HELPER_AGENTS[file.agent]})` : 'The team lead’s own';
  return [field('Runs with', select(key, [['', own], ...others], by ?? '', (v) => picked((v || undefined) as AgentId | undefined)))];
}

/** The model and effort of a member that works with another agent. */
export function byModelFields(key: string, m: Member & { by: AgentId }, file: RunsWith | undefined, change: (c: Partial<Member>) => void): HTMLElement[] {
  const model = select(`${key}.model`, [], '', (v) => change({ model: v }));
  const effort = select(`${key}.effort`, [], '', (v) => change({ effort: v as Member['effort'] }));
  const fields = [field(`${HELPER_AGENTS[m.by]} model`, model), field('Effort', effort)];
  fillModels(m.by, model, effort, m, file?.agent === m.by ? file.model : undefined);
  return fields;
}

/** Below the settings of a member, if it works with another agent. */
export function byNote(m: Member, file: RunsWith | undefined): HTMLElement[] {
  if (m.by) return [make('p', 'hint byHint', byHint(m.by))];
  if (!file) return [];
  const name = nameOf(file.agent, file.model);
  return [make('p', 'hint byHint', m.model ? `Its file says ${name}, but with a Claude model chosen here, Claude does it.` : `Its file says ${name}. Choose a Claude model here to have Claude do it instead. ${byHint(file.agent)}`)];
}

export function option(value: string, label: string): HTMLOptionElement {
  const el = make('option', '', label);
  el.value = value;
  return el;
}

export interface AgentGroup {
  title: string;
  agents: { ref: string; description: string }[];
}

export function agentGroups(agents: AgentInfo[]): AgentGroup[] {
  const from = (source: AgentInfo['source']) => agents.filter((a) => a.source === source);
  const plugins = [...new Set(from('plugin').map((a) => a.plugin ?? ''))];
  return [
    { title: 'This project', agents: from('project') },
    { title: 'Personal', agents: from('user') },
    ...plugins.map((p) => ({ title: p || 'Plugins', agents: from('plugin').filter((a) => (a.plugin ?? '') === p) })),
    { title: 'Built in', agents: BUILT_IN },
  ].filter((g) => g.agents.length);
}

/** Every agent, to choose one without dragging. `agents` is undefined while they are not known. */
export function agentSelect(key: string, agents: AgentInfo[] | undefined, empty: string, value: string, picked: (ref: string) => void): HTMLSelectElement {
  const el = select(key, [['', empty]], '', picked);
  const groups = agentGroups(agents ?? []);
  for (const g of groups) {
    const group = make('optgroup', '');
    group.label = g.title;
    group.append(...g.agents.map((a) => option(a.ref, a.ref)));
    el.append(group);
  }
  if (value && !groups.some((g) => g.agents.some((a) => a.ref === value))) el.append(option(value, agents ? `${value} (not found)` : value));
  el.value = value;
  return el;
}
