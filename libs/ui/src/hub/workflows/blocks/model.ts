import type { Block, FlowNode, Member, Step, StepHook, Workflow } from '@antiphon/shared/workflows/api';
import { flowOf, isBlock, newBlock, withFlow } from '@antiphon/shared/workflows/flow';

/**
 * A workflow as Blockly keeps it, and back. Without Blockly itself, so that it can be tested and is there before Blockly is loaded.
 * Each block carries all that belongs to it as its data, and only the arrangement is Blockly's. So nothing can be lost on the way.
 */

/** What a block is about. The agents of a step, and the steps in a condition or loop, are the blocks inside of it. */
export type BlockData =
  | { kind: 'lead'; lead: Omit<Workflow['lead'], 'mcp'> }
  | { kind: 'step'; step: Omit<Step, 'members' | 'hooks' | 'mcp'> }
  | { kind: 'member'; member: Omit<Member, 'skills' | 'mcp'> }
  | { kind: 'skill'; skill: string }
  /** An MCP server, beside an agent, a step or the lead. */
  | { kind: 'server'; server: string }
  | { kind: 'hook'; hook: StepHook }
  | { kind: 'block'; block: Block };
/** As in Scratch, a condition is one of two blocks, with a place for other steps or without. In the workflow both are an `if`. */
export type BlockType = 'lead' | 'step' | 'approval' | 'member' | 'skill' | 'server' | 'hook' | 'ifElse' | Block['kind'];

/** As Blockly saves a block. */
export interface SavedBlock {
  type: string;
  id?: string;
  x?: number;
  y?: number;
  extraState?: BlockData;
  /** What its fields say, only for the list of new blocks. */
  fields?: Record<string, string>;
  inputs?: Record<string, { block?: SavedBlock }>;
  next?: { block?: SavedBlock };
}
export interface SavedBlocks {
  blocks?: { languageVersion?: number; blocks: SavedBlock[] };
}

/** Where blocks can be inside of another one. The commands of a step are below its agents, and each skill is beside the agent or the skill before it. MCP servers come after the skills, or beside a step or the lead. */
export const INSIDE = { members: 'MEMBERS', skills: 'SKILLS', servers: 'SERVERS', do: 'DO', else: 'ELSE' } as const;

const typeOf = (d: BlockData): BlockType => (d.kind === 'step' ? (d.step.kind === 'approval' ? 'approval' : 'step') : d.kind === 'block' ? d.block.kind : d.kind);

/** Without what is inside, which is not part of its data. */
export const stepData = ({ members: _, hooks: __, mcp: ___, ...step }: Step): BlockData => ({ kind: 'step', step });
export const blockData = (b: Block): BlockData => ({ kind: 'block', block: b.kind === 'if' ? { ...b, do: [], else: [] } : { ...b, do: [] } });
export const memberData = ({ skills: _, mcp: __, ...member }: Member): BlockData => ({ kind: 'member', member });
export const skillData = (skill: string): BlockData => ({ kind: 'skill', skill });
export const serverData = (server: string): BlockData => ({ kind: 'server', server });
export const leadData = ({ mcp: _, ...lead }: Workflow['lead']): BlockData => ({ kind: 'lead', lead });
export const hookData = (hook: StepHook): BlockData => ({ kind: 'hook', hook });

/** One for the list of blocks to choose from. */
export const saved = (data: BlockData, inputs?: SavedBlock['inputs'], type = typeOf(data)): SavedBlock => ({ type, extraState: data, ...(inputs && Object.keys(inputs).length && { inputs }) });

/** One below the other. */
function chain(list: SavedBlock[]): { block?: SavedBlock } {
  return list.reduceRight<{ block?: SavedBlock }>((next, b) => ({ block: { ...b, ...(next.block && { next }) } }), {});
}
const inside = (parts: Record<string, SavedBlock[]>) => Object.fromEntries(Object.entries(parts).flatMap(([name, list]) => (list.length ? [[name, chain(list)]] : [])));

/** One beside the other. */
const servers = (names: string[] = [], input: string = INSIDE.servers): SavedBlock['inputs'] =>
  names.reduceRight<SavedBlock['inputs']>((rest, s, i) => ({ [i ? INSIDE.servers : input]: { block: saved(serverData(s), rest) } }), undefined);
const beside = ({ skills = [], mcp }: Member): SavedBlock['inputs'] =>
  skills.reduceRight<SavedBlock['inputs']>((rest, s) => ({ [INSIDE.skills]: { block: saved(skillData(s), rest) } }), servers(mcp, INSIDE.skills));

const LEAD_AT = { x: 24, y: 24 };

/**
 * `loose`: blocks that are not part of the workflow yet, and stay where they are. `elses`: the ids of the conditions that have a place for
 * other steps also while it is empty, which the workflow itself doesn't say.
 */
export function toBlocks(w: Workflow, loose: SavedBlock[] = [], at: { x?: number; y?: number } = LEAD_AT, elses: ReadonlySet<string> = new Set()): SavedBlocks {
  const list = (nodes: FlowNode[]): SavedBlock[] =>
    nodes.map((n) => {
      if (isBlock(n)) {
        const type = n.kind === 'if' && (n.else.length || elses.has(n.id)) ? 'ifElse' : n.kind;
        return saved(blockData(n), inside({ [INSIDE.do]: list(n.do), ...(n.kind === 'if' && { [INSIDE.else]: list(n.else) }) }), type);
      }
      const s = w.steps.find((x) => x.id === n.step)!;
      return saved(stepData(s), { ...servers(s.mcp), ...inside({ [INSIDE.members]: [...s.members.map((m) => saved(memberData(m), beside(m))), ...(s.hooks ?? []).map((h) => saved(hookData(h)))] }) });
    });
  const [lead] = [chain([saved(leadData(w.lead), servers(w.lead.mcp)), ...list(flowOf(w))]).block!];
  return { blocks: { languageVersion: 0, blocks: [{ ...lead, x: at.x, y: at.y }, ...loose] } };
}

/** The conditions with a place for other steps, by their ids. */
export function elsesIn(state: SavedBlocks): Set<string> {
  const ids = new Set<string>();
  const look = (b: SavedBlock) => {
    if (b.type === 'ifElse' && b.extraState?.kind === 'block') ids.add(b.extraState.block.id);
    for (const next of [...Object.values(b.inputs ?? {}), b.next]) if (next?.block) look(next.block);
  };
  state.blocks?.blocks.forEach(look);
  return ids;
}

const following = (first: SavedBlock | undefined): SavedBlock[] => {
  const list: SavedBlock[] = [];
  for (let b = first; b; b = b.next?.block) list.push(b);
  return list;
};
/** What hangs to the right of a block, each once. */
function hangingOn(b: SavedBlock): Pick<Member, 'skills' | 'mcp'> {
  const [skills, mcp] = [new Set<string>(), new Set<string>()];
  const nextTo = (x: SavedBlock) => (x.inputs?.[INSIDE.skills] ?? x.inputs?.[INSIDE.servers])?.block;
  for (let next = nextTo(b); next; next = nextTo(next)) {
    if (next.extraState?.kind === 'skill') skills.add(next.extraState.skill);
    if (next.extraState?.kind === 'server') mcp.add(next.extraState.server);
  }
  return { ...(skills.size && { skills: [...skills] }), ...(mcp.size && { mcp: [...mcp] }) };
}
const within = (b: SavedBlock, input: string) => following(b.inputs?.[input]?.block);

export interface FromBlocks {
  workflow: Workflow;
  /** Blocks that are not connected to the team lead, each with all that hangs on it. */
  loose: SavedBlock[];
  lead?: SavedBlock;
}

/** `before` has what no block shows, such as the name. */
export function fromBlocks(state: SavedBlocks, before: Workflow): FromBlocks {
  const top = state.blocks?.blocks ?? [];
  const lead = top.find((b) => b.extraState?.kind === 'lead');
  const steps: Step[] = [];
  const list = (blocks: SavedBlock[]): FlowNode[] =>
    blocks.flatMap((b): FlowNode[] => {
      const d = b.extraState;
      if (d?.kind === 'step') {
        const inStep = within(b, INSIDE.members);
        const members = inStep.flatMap((m): Member[] => {
          if (m.extraState?.kind !== 'member') return [];
          return [{ ...m.extraState.member, ...hangingOn(m) }];
        });
        const hooks = inStep.flatMap((h) => (h.extraState?.kind === 'hook' ? [h.extraState.hook] : []));
        const { mcp } = hangingOn(b);
        steps.push({ ...d.step, members, ...(hooks.length && { hooks }), ...(mcp && { mcp }) });
        return [{ step: d.step.id }];
      }
      if (d?.kind !== 'block') return [];
      const done = list(within(b, INSIDE.do));
      return [d.block.kind === 'if' ? { ...d.block, do: done, else: list(within(b, INSIDE.else)) } : { ...d.block, do: done }];
    });
  const flow = list(following(lead?.next?.block));
  const team = lead?.extraState?.kind === 'lead' ? { ...lead.extraState.lead, ...hangingOn(lead) } : before.lead;
  return { workflow: withFlow({ ...before, lead: team, steps }, flow), loose: top.filter((b) => b !== lead), ...(lead && { lead }) };
}

/** Whether both have the same blocks in the same places, so that only their data differs. */
export function sameShape(a: Workflow, b: Workflow): boolean {
  const shape = (w: Workflow) => {
    const list = (nodes: FlowNode[]): unknown[] =>
      nodes.map((n) => {
        if (!isBlock(n)) {
          const s = w.steps.find((x) => x.id === n.step);
          return [n.step, s?.kind, s?.members.map((m) => [m.skills?.length ?? 0, m.mcp?.length ?? 0]), s?.hooks?.length ?? 0, s?.mcp?.length ?? 0];
        }
        return [n.id, n.kind, list(n.do), n.kind === 'if' ? list(n.else) : 0];
      });
    return JSON.stringify([w.lead.mcp?.length ?? 0, list(flowOf(w))]);
  };
  return shape(a) === shape(b);
}

/**
 * Gives new blocks an id of their own: those from the list have none, and copies have that of the original. `isNew` says which
 * ones came in just now. What copies say about each other, such as where to go back to, is then about the copies.
 * Returns what changed, by the place in the list.
 */
export function freshIds(all: { data: BlockData; isNew: boolean }[]): Map<number, BlockData> {
  const idOf = (d: BlockData) => (d.kind === 'step' ? d.step.id : d.kind === 'block' ? d.block.id : '');
  const taken = new Set(all.flatMap((x) => (!x.isNew && idOf(x.data) ? [idOf(x.data)] : [])));
  const lists = new Set(all.flatMap(({ data: d, isNew }) => (!isNew && d.kind === 'step' && d.step.makes ? [d.step.makes] : [])));
  const free = (letter: string) => {
    let n = 1;
    while (taken.has(`${letter}${n}`)) n++;
    return `${letter}${n}`;
  };
  const ids = new Map<string, string>();
  const names = new Map<string, string>();
  const fresh = new Map<number, BlockData>();
  all.forEach(({ data: d, isNew }, i) => {
    if (!isNew || (d.kind !== 'step' && d.kind !== 'block')) return;
    const old = idOf(d);
    const id = old && !taken.has(old) ? old : free(d.kind === 'step' ? 's' : 'b');
    taken.add(id);
    if (old && id !== old) ids.set(old, id);
    if (d.kind === 'block') return void fresh.set(i, { ...d, block: { ...d.block, id } });
    const { makes } = d.step;
    let name = makes;
    for (let n = 2; makes && lists.has(name!); n++) name = `${makes}-${n}`;
    if (makes && name !== makes) names.set(makes, name!);
    if (name) lists.add(name);
    fresh.set(i, { ...d, step: { ...d.step, id, ...(name && { makes: name }) } });
  });
  for (const [i, d] of fresh) {
    if (d.kind === 'step' && d.step.repeat && ids.has(d.step.repeat.step)) fresh.set(i, { ...d, step: { ...d.step, repeat: { ...d.step.repeat, step: ids.get(d.step.repeat.step)! } } });
    if (d.kind === 'block' && d.block.kind === 'each' && names.has(d.block.list)) fresh.set(i, { ...d, block: { ...d.block, list: names.get(d.block.list)! } });
    if (JSON.stringify(fresh.get(i)) === JSON.stringify(all[i].data)) fresh.delete(i);
  }
  return fresh;
}

/** By their types. */
export const NEW_BLOCKS = {
  step: stepData({ id: '', kind: 'agents', title: '', instructions: '', members: [] }),
  approval: stepData({ id: '', kind: 'approval', title: 'Your approval', instructions: '', members: [] }),
  if: blockData(newBlock('if', '')),
  ifElse: blockData(newBlock('if', '')),
  until: blockData(newBlock('until', '')),
  each: blockData(newBlock('each', '')),
} satisfies Partial<Record<BlockType, BlockData>>;
export const newBlocks = (): SavedBlock[] => Object.entries(NEW_BLOCKS).map(([type, d]) => saved(d, undefined, type as BlockType));
