import type { AgentInfo } from '../library/api';
import { runsWith } from '../agents/common/abilities';
import type { EffortSetting } from '../types';
import type { Block, BlockKind, FlowNode, Member, OnFail, Place, Step, StepHook, Workflow } from './api';
import { LONGEST_SERVER } from '../mcp/api';
import { around, backTargets, blocksIn, blockText, changeNode, flowOf, insertNode, listsBefore, MAX_DEPTH, MAX_ITEMS, moveNode, newBlock, removeNode, stepsIn, unwrap, withFlow } from './flow';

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

/** A number counts the places outside of all conditions and loops. */
const placed = (at: number | Place): Place => (typeof at === 'number' ? { block: '', part: 'do', at } : at);

/** Adds a step at a place between the others: 0 is before the first one. */
export function addStep(w: Workflow, at: number | Place, kind: Step['kind'], ...members: Member[]): Workflow {
  const step: Step = { id: freeId(w), kind, title: kind === 'approval' ? 'Your approval' : '', instructions: '', members };
  return withFlow({ ...w, steps: [...w.steps, step] }, insertNode(flowOf(w), placed(at), { step: step.id }));
}

/** A list that gets another name keeps it in the loops that use it. */
export function changeStep(w: Workflow, id: string, change: Partial<Omit<Step, 'id'>>): Workflow {
  const was = w.steps.find((s) => s.id === id)?.makes;
  const now = { ...w, steps: w.steps.map((s) => (s.id === id ? { ...s, ...change } : s)) };
  const isShared = w.steps.some((s) => s.id !== id && s.makes === was);
  if (!w.flow || !was || !change.makes || isShared) return now;
  const users = blocksIn(w.flow).filter((b) => b.kind === 'each' && b.list === was);
  return { ...now, flow: users.reduce((flow, b) => changeNode(flow, b.id, (x) => ({ ...x, list: change.makes }) as Block), w.flow) };
}

/** Moves a step, or a condition or loop with all that is in it. `at` counts the places as they are now, so its own two places change nothing. */
export function moveStep(w: Workflow, id: string, at: number | Place): Workflow {
  const flow = flowOf(w);
  const moved = moveNode(flow, id, placed(at));
  return moved === flow ? w : withFlow(w, moved);
}

/** Steps that went back to it no longer go back. */
export function removeStep(w: Workflow, id: string): Workflow {
  const now = withFlow(w, removeNode(flowOf(w), id));
  return { ...now, steps: now.steps.map((s) => (s.repeat?.step === id ? { ...s, repeat: undefined } : s)) };
}

export function addBlock(w: Workflow, at: number | Place, kind: BlockKind): Workflow {
  return withFlow(w, insertNode(flowOf(w), placed(at), newBlock(kind, freeId(w, 'b'))));
}

/** What a user can set of a condition or loop, besides what is in it. */
export type BlockSettings = Partial<{ condition: string; max: number; item: string; list: string }>;
export function changeBlock(w: Workflow, id: string, change: BlockSettings): Workflow {
  return { ...w, flow: changeNode(flowOf(w), id, (b) => ({ ...b, ...change }) as Block) };
}

/** Its steps stay. */
export const removeBlock = (w: Workflow, id: string): Workflow => withFlow(w, unwrap(flowOf(w), id));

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
export function moveMemberToNewStep(w: Workflow, from: string, index: number, at: number | Place): Workflow {
  const member = w.steps.find((s) => s.id === from)?.members[index];
  return member ? addStep(removeMember(w, from, index), at, 'agents', member) : w;
}

export const FIX_ROUNDS = 3;
export const newHook = (command = ''): StepHook => ({ command, onFail: 'fix', maxRounds: FIX_ROUNDS });

export const addHook = (w: Workflow, step: string, hook = newHook()): Workflow => withHooks(w, step, (list) => [...list, hook]);
export const removeHook = (w: Workflow, step: string, index: number): Workflow => withHooks(w, step, (list) => list.filter((_, i) => i !== index));
export function changeHook(w: Workflow, step: string, index: number, change: Partial<StepHook>): Workflow {
  return withHooks(w, step, (list) => list.map((h, i) => (i === index ? { ...h, ...change } : h)));
}

function withHooks(w: Workflow, step: string, change: (list: StepHook[]) => StepHook[]): Workflow {
  return { ...w, steps: w.steps.map((s) => (s.id === step && s.kind === 'agents' ? { ...s, hooks: change(s.hooks ?? []) } : s)) };
}

/** Every command that a workflow has run, each once. */
export const commandsOf = (steps: { hooks?: StepHook[] }[]): string[] => [...new Set(steps.flatMap((s) => (s.hooks ?? []).map((h) => h.command.trim())))].filter(Boolean);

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
  const lists = w.steps.flatMap((s) => s.makes || []);
  w.steps.forEach((s, i) => {
    const name = stepName(w, i);
    if (s.makes !== undefined && s.kind === 'agents') {
      if (!isName(s.makes)) errors.push(`${name}: give its list a name in lower case, such as "tasks".`);
      else if (lists.filter((l) => l === s.makes).length > 1) errors.push(`Two steps make a list called "${s.makes}". Give one of them another name.`);
    }
    if (s.kind === 'agents' && !s.members.length) errors.push(`${name} has no agents. Add one, or remove the step.`);
    for (const m of s.members) {
      if (!m.agent) errors.push(`${name}: choose an agent for every place.`);
      else if (!isAgent(m.agent)) errors.push(`${name}: "${m.agent}" is not the name of an agent.`);
      for (const skill of m.skills ?? []) if (!isAgent(skill)) errors.push(`${name}: "${skill}" is not the name of a skill.`);
      errors.push(...serverErrors(name, m.mcp));
      if (m.model && !m.by && !MODELS.includes(m.model)) errors.push(`${name}: the model of ${m.agent} must be one of ${MODELS.join(', ')}.`);
    }
    errors.push(...serverErrors(name, s.mcp));
    for (const h of s.hooks ?? []) {
      if (!h.command.trim()) errors.push(`${name}: a hook has no command. Say what to run, or remove it.`);
      if (h.onFail === 'fix' && !isCount(h.maxRounds ?? FIX_ROUNDS, MAX_ROUNDS)) errors.push(`${name}: choose 1 to ${MAX_ROUNDS} rounds for its hook.`);
    }
    if (!s.repeat) return;
    const back = w.steps.findIndex((x) => x.id === s.repeat!.step);
    if (back < 0 || back >= i) errors.push(`${name} goes back to a step that does not come before it. Choose an earlier step.`);
    else if (!backTargets(w, s.id).some((x) => x.id === s.repeat!.step)) errors.push(`${name} goes back into a condition or loop that it isn't in. Choose another step.`);
    const { maxRounds } = s.repeat;
    if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > MAX_ROUNDS) errors.push(`${name}: choose 1 to ${MAX_ROUNDS} rounds.`);
  });
  for (const b of blocksIn(w.flow ?? [])) errors.push(...blockErrors(w, b));
  errors.push(...serverErrors('Team lead', w.lead.mcp));
  if (w.lead.agent && !isAgent(w.lead.agent)) errors.push(`"${w.lead.agent}" is not the name of an agent.`);
  return [...new Set(errors)];
}

function blockErrors(w: Workflow, b: Block): string[] {
  const errors: string[] = [];
  const name = blockText(b);
  const outer = around(w.flow!, b.id)!;
  if (outer.length === MAX_DEPTH) errors.push(`${name}: at most ${MAX_DEPTH} conditions and loops can be inside each other.`);
  if (!b.do.length) errors.push(`${name} has no steps${b.kind === 'if' && b.else.length ? ' for when it is true' : ''}. Add one, or remove it.`);
  if (b.kind !== 'each') {
    if (!oneLine(b.condition)) errors.push(b.kind === 'if' ? 'An “If” has no condition. Say when its steps are to be done.' : 'A “Repeat until” has no condition. Say what has to be true to go on.');
    if (b.kind === 'until' && !isCount(b.max, MAX_ROUNDS)) errors.push(`${name}: choose 1 to ${MAX_ROUNDS} rounds.`);
    return errors;
  }
  if (!isName(b.item)) errors.push(`${name}: call one item by a name in lower case, such as "task".`);
  else if (outer.some((x) => x.block.kind === 'each' && x.block.item === b.item)) errors.push(`${name}: the loop around it calls its item "${b.item}" too. Choose another name.`);
  if (!isCount(b.max, MAX_ITEMS)) errors.push(`${name}: choose 1 to ${MAX_ITEMS} items.`);
  if (b.list && !listsBefore(w, b.id).includes(b.list)) {
    const maker = w.steps.findIndex((s) => s.makes === b.list);
    errors.push(
      maker < 0
        ? `${name}: no step makes a list called "${b.list}". Set it in the step that gives it, or choose another list.`
        : `${name}: ${stepName(w, maker)} makes "${b.list}", but it comes later or may be skipped. It has to be done for sure before the loop.`,
    );
  }
  return errors;
}

const isCount = (n: number, most: number) => Number.isInteger(n) && n >= 1 && n <= most;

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

export const isServerName = (name: string) => isName(name) && name.length <= LONGEST_SERVER;
const serverErrors = (where: string, names: string[] = []) => names.filter((n) => !isServerName(n)).map((n) => `${where}: "${n}" can't be the name of an MCP server.`);

export const isName = (name: string) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64;
/** It goes into the instructions between backticks. */
const isAgent = (ref: string) => !/[`\r\n]/.test(ref);

/** A workflow from a file or the page, with everything in place whatever was in it. Undefined if it isn't one. */
export function cleanWorkflow(data: unknown): Workflow | undefined {
  if (!isObject(data)) return undefined;
  // Under another name in files with conditions and loops, see `kept`.
  const listed = data.steps ?? data.flowSteps;
  if (!Array.isArray(listed)) return undefined;
  const lead = isObject(data.lead) ? data.lead : {};
  const ids = new Set<string>();
  const steps = listed.filter(isObject).map((s, i): Step => {
    let id = text(s.id) || `s${i + 1}`;
    while (ids.has(id)) id += 'x';
    ids.add(id);
    const kind = s.kind === 'approval' ? 'approval' : 'agents';
    const members = kind === 'agents' && Array.isArray(s.members) ? s.members.filter(isObject).map(cleanMember) : [];
    const step: Step = { id, kind, title: text(s.title), instructions: text(s.instructions), members };
    if (kind === 'agents' && typeof s.makes === 'string') step.makes = s.makes.trim();
    const hooks = kind === 'agents' && Array.isArray(s.hooks) ? s.hooks.filter(isObject).map(cleanHook) : [];
    if (hooks.length) step.hooks = hooks;
    const mcp = kind === 'agents' ? names(s.mcp) : [];
    if (mcp.length) step.mcp = mcp;
    if (isObject(s.repeat)) step.repeat = { step: text(s.repeat.step), maxRounds: Number(s.repeat.maxRounds) || 1 };
    return step;
  });
  const compactAt = cleanLimit(data.compactAt);
  const mcp = names(lead.mcp);
  const flow = data.flow === undefined ? undefined : cleanFlow(data.flow, ids);
  // Without its conditions, all branches would be done. So one that can't be understood is no workflow.
  if (data.flow !== undefined && (!flow || stepsIn(flow).length !== steps.length || new Set(stepsIn(flow)).size !== steps.length || stepsIn(flow).some((id) => !ids.has(id)))) return undefined;
  const w: Workflow = {
    name: text(data.name),
    description: oneLine(text(data.description)),
    track: data.track !== false, // workflows from before there was a choice don't say
    lead: { agent: text(lead.agent), instructions: text(lead.instructions), ...(mcp.length && { mcp }) },
    steps,
    ...(compactAt !== undefined && { compactAt }),
  };
  return flow ? withFlow(w, flow) : w;
}

/** `taken` = the ids of the steps, which a block must not have. Undefined if there is something in it that this version doesn't know. */
function cleanFlow(data: unknown, taken: Set<string>): FlowNode[] | undefined {
  const used = new Set(taken);
  const freeOne = (id: string) => {
    for (let n = 1; !id || used.has(id); n++) id = `b${n}`;
    used.add(id);
    return id;
  };
  const list = (nodes: unknown): FlowNode[] | undefined => {
    if (!Array.isArray(nodes)) return undefined;
    const clean = nodes.map(node);
    return clean.every((n) => n !== undefined) ? (clean as FlowNode[]) : undefined;
  };
  const node = (n: unknown): FlowNode | undefined => {
    if (!isObject(n)) return undefined;
    if (n.kind === undefined) return typeof n.step === 'string' ? { step: n.step } : undefined;
    const id = freeOne(text(n.id));
    const inside = list(n.do);
    if (!inside) return undefined;
    if (n.kind === 'if') {
      const other = list(n.else ?? []);
      return other && { id, kind: 'if', condition: oneLine(text(n.condition)), do: inside, else: other };
    }
    if (n.kind === 'until') return { id, kind: 'until', condition: oneLine(text(n.condition)), max: Number(n.max) || 1, do: inside };
    return n.kind === 'each' ? { id, kind: 'each', item: text(n.item).trim(), list: text(n.list).trim(), max: Number(n.max) || 1, do: inside } : undefined;
  };
  return list(data);
}

/**
 * How it is written into a file. A version from before there were conditions doesn't know them and would have both branches
 * done, so its steps have another name there: such a version then says that this is no workflow.
 */
export function kept(w: Workflow): object {
  if (!w.flow) return w;
  const { steps, ...rest } = w;
  return { ...rest, flowSteps: steps };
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
  const [skills, mcp] = [names(m.skills), names(m.mcp)];
  return { agent: text(m.agent), ...own, task: text(m.task), ...(skills.length && { skills }), ...(mcp.length && { mcp }) };
}

/** Each once. */
const names = (list: unknown): string[] => (Array.isArray(list) ? [...new Set(list.map((s) => text(s).trim()).filter(Boolean))] : []);

const ON_FAIL: unknown[] = ['fix', 'ask', 'note'] satisfies OnFail[];
function cleanHook(h: Record<string, unknown>): StepHook {
  const onFail = (ON_FAIL.includes(h.onFail) ? h.onFail : 'fix') as OnFail;
  return { command: text(h.command).trim(), onFail, ...(onFail === 'fix' && { maxRounds: Number(h.maxRounds ?? FIX_ROUNDS) || 1 }) };
}

function withMembers(w: Workflow, step: string, change: (list: Member[]) => Member[]): Workflow {
  return { ...w, steps: w.steps.map((s) => (s.id === step && s.kind === 'agents' ? { ...s, members: change(s.members) } : s)) };
}

function freeId(w: Workflow, letter = 's'): string {
  const taken = new Set([...w.steps, ...blocksIn(w.flow ?? [])].map((x) => x.id));
  let n = letter === 's' ? w.steps.length + 1 : 1;
  while (taken.has(`${letter}${n}`)) n++;
  return `${letter}${n}`;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
