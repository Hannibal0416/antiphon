import type { AgentInfo } from '../library/api';
import { runsWith } from '../agents/common/abilities';
import type { EffortSetting } from '../types';
import type { Member, Step, Workflow } from './api';

/**
 * Changes to a workflow. Each returns a new one and leaves the old one as it was.
 * Used by the page and the extension, so nothing here may need either.
 */

/** Agents that come with Claude Code. */
export const BUILT_IN = [
  { ref: 'general-purpose', description: 'Can do anything Claude can: research, write and run code.' },
  { ref: 'Explore', description: 'Searches the project quickly. Changes nothing.' },
  { ref: 'Plan', description: 'Studies the code and makes a plan. Changes nothing.' },
];
/** The models the Agent tool takes. */
export const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const MAX_ROUNDS = 10;
/** Every step pays again for all that the lead still has in its conversation, so without a choice it is kept small. */
export const COMPACT_AT = 150_000;
/** Claude Code takes no less. */
export const LEAST_COMPACT_AT = 100_000;

/** Commands of Claude Code itself; a file with such a name would not be reached. */
export const TAKEN = new Set(
  'add-dir agents btw bug clear compact config context cost doctor exit export fast help hooks ide init insights login logout loop mcp memory model permissions plan plugin quit rename resume review rewind sandbox security-review simplify skills stats status statusline tasks theme usage vim'.split(
    ' ',
  ),
);

export const newMember = (agent: string, task = ''): Member => ({ agent, model: '', effort: '', task });

export function emptyWorkflow(): Workflow {
  return { name: '', description: '', track: true, lead: { agent: '', instructions: '' }, steps: [] };
}

/** "Step 2: Review" */
export function stepName(w: Workflow, index: number): string {
  const title = oneLine(w.steps[index]?.title ?? '');
  return `Step ${index + 1}${title && `: ${title}`}`;
}

/** Adds a step at a place between the others: 0 is before the first one. */
export function addStep(w: Workflow, at: number, kind: Step['kind'], ...members: Member[]): Workflow {
  const step: Step = { id: freeId(w), kind, title: kind === 'approval' ? 'Your approval' : '', instructions: '', members };
  return { ...w, steps: [...w.steps.slice(0, at), step, ...w.steps.slice(at)] };
}

export function changeStep(w: Workflow, id: string, change: Partial<Omit<Step, 'id'>>): Workflow {
  return { ...w, steps: w.steps.map((s) => (s.id === id ? { ...s, ...change } : s)) };
}

/** `at` counts the places between the steps as they are now, so a step's own two places change nothing. */
export function moveStep(w: Workflow, id: string, at: number): Workflow {
  const from = w.steps.findIndex((s) => s.id === id);
  if (from < 0 || at === from || at === from + 1) return w;
  const steps = w.steps.filter((s) => s.id !== id);
  steps.splice(at > from ? at - 1 : at, 0, w.steps[from]);
  return { ...w, steps };
}

/** Steps that went back to it no longer go back. */
export function removeStep(w: Workflow, id: string): Workflow {
  const steps = w.steps.filter((s) => s.id !== id);
  return { ...w, steps: steps.map((s) => (s.repeat?.step === id ? { ...s, repeat: undefined } : s)) };
}

export function addMember(w: Workflow, step: string, member: Member): Workflow {
  return withMembers(w, step, (list) => [...list, member]);
}

export function changeMember(w: Workflow, step: string, index: number, change: Partial<Member>): Workflow {
  return withMembers(w, step, (list) => list.map((m, i) => (i === index ? { ...m, ...change } : m)));
}

export function removeMember(w: Workflow, step: string, index: number): Workflow {
  return withMembers(w, step, (list) => list.filter((_, i) => i !== index));
}

export function moveMember(w: Workflow, from: string, index: number, to: string): Workflow {
  const member = w.steps.find((s) => s.id === from)?.members[index];
  const target = w.steps.find((s) => s.id === to);
  if (!member || target?.kind !== 'agents' || from === to) return w;
  return addMember(removeMember(w, from, index), to, member);
}

/** Moves a member out of its step into a new one at a place between the steps. */
export function moveMemberToNewStep(w: Workflow, from: string, index: number, at: number): Workflow {
  const member = w.steps.find((s) => s.id === from)?.members[index];
  return member ? addStep(removeMember(w, from, index), at, 'agents', member) : w;
}

/** "review-2" if there already is a "review". */
export function freeName(name: string, taken: string[]): string {
  let free = name;
  for (let n = 2; taken.includes(free); n++) free = `${name}-${n}`;
  return free;
}

/** What has to be fixed before it can be saved. */
export function findErrors(w: Workflow): string[] {
  const errors: string[] = [];
  if (!w.name) errors.push('Give the workflow a name.');
  else if (!isName(w.name)) errors.push('The name can have lower case letters, digits and single dashes, such as "build-and-review", up to 64 in all.');
  else if (TAKEN.has(w.name)) errors.push(`Choose another name: /${w.name} is a command of Claude Code itself.`);
  if (!w.steps.some((s) => s.kind === 'agents')) errors.push('Add a step with at least one agent.');
  w.steps.forEach((s, i) => {
    const name = stepName(w, i);
    if (s.kind === 'agents' && !s.members.length) errors.push(`${name} has no agents. Add one, or remove the step.`);
    for (const m of s.members) {
      if (!m.agent) errors.push(`${name}: choose an agent for every place.`);
      else if (!isAgent(m.agent)) errors.push(`${name}: "${m.agent}" is not the name of an agent.`);
      if (m.model && !m.by && !MODELS.includes(m.model)) errors.push(`${name}: the model of ${m.agent} must be one of ${MODELS.join(', ')}.`);
    }
    if (!s.repeat) return;
    const back = w.steps.findIndex((x) => x.id === s.repeat!.step);
    if (back < 0 || back >= i) errors.push(`${name} goes back to a step that does not come before it. Choose an earlier step.`);
    const { maxRounds } = s.repeat;
    if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > MAX_ROUNDS) errors.push(`${name}: choose 1 to ${MAX_ROUNDS} rounds.`);
  });
  if (w.lead.agent && !isAgent(w.lead.agent)) errors.push(`"${w.lead.agent}" is not the name of an agent.`);
  return [...new Set(errors)];
}

/** Agents that are used but not there (any more). `known` are the ones that were found. */
export function missingAgents(w: Workflow, known: string[]): string[] {
  const used = [w.lead.agent, ...w.steps.flatMap((s) => s.members.map((m) => m.agent))];
  const all = new Set([...known, ...BUILT_IN.map((b) => b.ref)]);
  return [...new Set(used)].filter((a) => a && !all.has(a));
}

/** The agent file a member uses. */
export const fileOf = (ref: string, agents: AgentInfo[] | undefined) => agents?.find((a) => a.ref === ref && !a.hidden);

/** With what the agent's file says about working with another agent. A Claude model chosen in the workflow keeps it with Claude. */
export function asInFile(m: Member, agents: AgentInfo[] | undefined): Member {
  const file = fileOf(m.agent, agents)?.by;
  if (!file || (m.by ? m.by !== file.agent : m.model)) return m;
  return { ...m, by: file.agent, model: m.model || file.model, effort: (m.by && m.effort) || file.effort };
}

export const isName = (name: string) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64;
/** It goes into the instructions between backticks. */
const isAgent = (ref: string) => !/[`\r\n]/.test(ref);

/** A workflow from a file or the page, with everything in place whatever was in it. Undefined if it isn't one. */
export function cleanWorkflow(data: unknown): Workflow | undefined {
  if (!isObject(data) || !Array.isArray(data.steps)) return undefined;
  const lead = isObject(data.lead) ? data.lead : {};
  const ids = new Set<string>();
  const steps = data.steps.filter(isObject).map((s, i): Step => {
    let id = text(s.id) || `s${i + 1}`;
    while (ids.has(id)) id += 'x';
    ids.add(id);
    const kind = s.kind === 'approval' ? 'approval' : 'agents';
    const members = kind === 'agents' && Array.isArray(s.members) ? s.members.filter(isObject).map(cleanMember) : [];
    const step: Step = { id, kind, title: text(s.title), instructions: text(s.instructions), members };
    if (isObject(s.repeat)) step.repeat = { step: text(s.repeat.step), maxRounds: Number(s.repeat.maxRounds) || 1 };
    return step;
  });
  const compactAt = cleanLimit(data.compactAt);
  return {
    name: text(data.name),
    description: oneLine(text(data.description)),
    track: data.track !== false, // workflows from before there was a choice don't say
    lead: { agent: text(lead.agent), instructions: text(lead.instructions) },
    steps,
    ...(compactAt !== undefined && { compactAt }),
  };
}

/** The usual limit is left out, so workflows from before there was a choice stay as they are. */
function cleanLimit(v: unknown): number | undefined {
  if (v === 0 || v === 'auto') return 0;
  return Number.isInteger(v) && (v as number) >= LEAST_COMPACT_AT && v !== COMPACT_AT ? (v as number) : undefined;
}

function cleanMember(m: Record<string, unknown>): Member {
  const effort = text(m.effort);
  const other = runsWith({ ...m, agent: m.by });
  const own = other ? { model: other.model, effort: other.effort, by: other.agent } : { model: text(m.model), effort: (EFFORTS.includes(effort) ? effort : '') as EffortSetting };
  return { agent: text(m.agent), ...own, task: text(m.task) };
}

function withMembers(w: Workflow, step: string, change: (list: Member[]) => Member[]): Workflow {
  return { ...w, steps: w.steps.map((s) => (s.id === step && s.kind === 'agents' ? { ...s, members: change(s.members) } : s)) };
}

function freeId(w: Workflow): string {
  let n = w.steps.length + 1;
  while (w.steps.some((s) => s.id === `s${n}`)) n++;
  return `s${n}`;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
