import type { Block, BlockKind, FlowNode, Place, Step, Workflow } from './api';

/**
 * How conditions and loops hold the steps of a workflow. `steps` stays a plain list, because runs, the board and the pictures
 * count steps by their place in it, and `flow` only arranges them. Everything here gives back something new and changes nothing.
 */

/** So many can be inside each other. */
export const MAX_DEPTH = 5;
export const MAX_ITEMS = 50;

export const isBlock = (n: FlowNode): n is Block => 'kind' in n;
const keyOf = (n: FlowNode) => (isBlock(n) ? n.id : n.step);

/** Its order, also of a workflow without conditions and loops. */
export const flowOf = (w: Workflow): FlowNode[] => w.flow ?? w.steps.map((s) => ({ step: s.id }));

type Part = Place['part'];
/** What can be inside of it, in the order in which it is read. */
export const partsOf = (b: Block): { part: Part; nodes: FlowNode[] }[] => [{ part: 'do', nodes: b.do }, ...(b.kind === 'if' ? [{ part: 'else' as const, nodes: b.else }] : [])];

/** The ids of all steps in it. */
export const stepsIn = (nodes: FlowNode[]): string[] => nodes.flatMap((n) => (isBlock(n) ? partsOf(n).flatMap((p) => stepsIn(p.nodes)) : [n.step]));
export const blocksIn = (nodes: FlowNode[]): Block[] => nodes.flatMap((n) => (isBlock(n) ? [n, ...partsOf(n).flatMap((p) => blocksIn(p.nodes))] : []));

/** Puts the steps in the order of `flow`, and leaves out those that aren't in it. */
export function withFlow(w: Workflow, flow: FlowNode[]): Workflow {
  const { flow: _, ...rest } = w;
  const steps = stepsIn(flow).flatMap((id) => w.steps.find((s) => s.id === id) ?? []);
  return { ...rest, steps, ...(flow.some(isBlock) && { flow }) };
}

/** The blocks around a step or a block, the outermost first. Undefined if it isn't there. */
export function around(nodes: FlowNode[], key: string): { block: Block; part: Part }[] | undefined {
  for (const n of nodes) {
    if (keyOf(n) === key) return [];
    if (!isBlock(n)) continue;
    for (const { part, nodes: inside } of partsOf(n)) {
      const found = around(inside, key);
      if (found) return [{ block: n, part }, ...found];
    }
  }
  return undefined;
}

/** What is in one part of a block, or beside all blocks. */
export function nodesAt(flow: FlowNode[], { block, part }: Omit<Place, 'at'>): FlowNode[] | undefined {
  if (!block) return flow;
  const b = blocksIn(flow).find((x) => x.id === block);
  return b && partsOf(b).find((p) => p.part === part)?.nodes;
}

/** Where a step or a block is. */
export function placeOf(flow: FlowNode[], key: string): Place | undefined {
  const outer = around(flow, key);
  if (!outer) return undefined;
  const last = outer.at(-1);
  const where = { block: last?.block.id ?? '', part: last?.part ?? 'do' } as const;
  return { ...where, at: nodesAt(flow, where)!.findIndex((n) => keyOf(n) === key) };
}

const sameList = (a: Place, b: Place) => a.block === b.block && a.part === b.part;

/** Changes one list of nodes, wherever it is. */
function inList(nodes: FlowNode[], where: Omit<Place, 'at'>, change: (list: FlowNode[]) => FlowNode[]): FlowNode[] {
  if (!where.block) return change(nodes);
  return nodes.map((n) => {
    if (!isBlock(n)) return n;
    const next = (part: Part, list: FlowNode[]) => (n.id === where.block && part === where.part ? change(list) : inList(list, where, change));
    return n.kind === 'if' ? { ...n, do: next('do', n.do), else: next('else', n.else) } : { ...n, do: next('do', n.do) };
  });
}

export const insertNode = (flow: FlowNode[], at: Place, ...nodes: FlowNode[]): FlowNode[] => inList(flow, at, (list) => [...list.slice(0, at.at), ...nodes, ...list.slice(at.at)]);

export function removeNode(flow: FlowNode[], key: string): FlowNode[] {
  const place = placeOf(flow, key);
  return place ? inList(flow, place, (list) => list.filter((n) => keyOf(n) !== key)) : flow;
}

/** Whether it would change anything there: not in its own two places, and never inside of itself. */
export function canMove(flow: FlowNode[], key: string, to: Place): boolean {
  const from = placeOf(flow, key);
  if (!from || !nodesAt(flow, to)) return false;
  if (sameList(from, to) && (to.at === from.at || to.at === from.at + 1)) return false;
  return to.block !== key && !(to.block && around(flow, to.block)!.some((x) => x.block.id === key));
}

/** `to` counts the places as they are now, before it is taken out. */
export function moveNode(flow: FlowNode[], key: string, to: Place): FlowNode[] {
  if (!canMove(flow, key, to)) return flow;
  const from = placeOf(flow, key)!;
  const node = nodesAt(flow, from)![from.at];
  return insertNode(removeNode(flow, key), sameList(from, to) && to.at > from.at ? { ...to, at: to.at - 1 } : to, node);
}

/** The next place up (-1) or down (1), which can lead into a block or out of it. Undefined at the end. */
export function nextPlace(flow: FlowNode[], key: string, way: -1 | 1): Place | undefined {
  const from = placeOf(flow, key);
  if (!from) return undefined;
  const list = nodesAt(flow, from)!;
  const beside = list[from.at + way];
  if (beside && isBlock(beside)) {
    const { part, nodes } = way < 0 ? partsOf(beside).at(-1)! : partsOf(beside)[0];
    return { block: beside.id, part, at: way < 0 ? nodes.length : 0 };
  }
  if (beside) return { ...from, at: way < 0 ? from.at - 1 : from.at + 2 };
  if (!from.block) return undefined;
  const parts = partsOf(blocksIn(flow).find((b) => b.id === from.block)!);
  const other = parts[parts.findIndex((p) => p.part === from.part) + way];
  if (other) return { block: from.block, part: other.part, at: way < 0 ? other.nodes.length : 0 };
  const out = placeOf(flow, from.block)!;
  return way < 0 ? out : { ...out, at: out.at + 1 };
}

/** Changes a block, wherever it is. */
export const changeNode = (flow: FlowNode[], id: string, change: (b: Block) => Block): FlowNode[] =>
  flow.map((n) => {
    if (!isBlock(n)) return n;
    if (n.id === id) return change(n);
    return n.kind === 'if' ? { ...n, do: changeNode(n.do, id, change), else: changeNode(n.else, id, change) } : { ...n, do: changeNode(n.do, id, change) };
  });

/** Takes away the block, and leaves what was in it in its place. */
export function unwrap(flow: FlowNode[], id: string): FlowNode[] {
  const block = blocksIn(flow).find((b) => b.id === id);
  const place = placeOf(flow, id);
  return block && place ? insertNode(removeNode(flow, id), place, ...partsOf(block).flatMap((p) => p.nodes)) : flow;
}

export function newBlock(kind: BlockKind, id: string): Block {
  if (kind === 'if') return { id, kind, condition: '', do: [], else: [] };
  return kind === 'until' ? { id, kind, condition: '', max: 3, do: [] } : { id, kind, item: 'item', list: '', max: 20, do: [] };
}

/** In a few words: 'If "the build fails"'. */
export function blockText(b: Block): string {
  const quoted = (text: string) => `“${text.replace(/\s+/g, ' ').trim() || '…'}”`;
  if (b.kind === 'if') return `If ${quoted(b.condition)}`;
  if (b.kind === 'until') return `Repeat until ${quoted(b.condition)}, at most ${b.max === 1 ? 'once' : `${b.max} times`}`;
  return `For each ${b.item || '…'} in ${b.list || 'your request'}, at most ${b.max}`;
}

/** All of it in one line, with `word` for each step: 'Plan → For each task in tasks, at most 20: [Build → Check]'. */
export const flowText = (w: Workflow, word: (s: Step) => string): string => {
  const line = (nodes: FlowNode[]): string =>
    nodes
      .map((n) => {
        if (!isBlock(n)) return word(w.steps.find((s) => s.id === n.step)!);
        return `${blockText(n)}: [${line(n.do)}]${n.kind === 'if' && n.else.length ? `, otherwise: [${line(n.else)}]` : ''}`;
      })
      .join(' → ');
  return line(flowOf(w));
};

/** Where a step is, such as 'For each task in tasks, at most 20 → Otherwise, if not “the build fails”'. Empty for one that is in no block. */
export const whereIs = (flow: FlowNode[], key: string): string =>
  (around(flow, key) ?? []).map(({ block, part }) => (part === 'else' ? blockText(block).replace(/^If/, 'Otherwise, if not') : blockText(block))).join(' → ');

const MAX_SHORT = 36;
/** The same for a picture with little room, and only of the innermost one: "if the build fails". */
export function shortWhere(flow: FlowNode[], key: string): string {
  const { block: b, part } = around(flow, key)?.at(-1) ?? {};
  if (!b) return '';
  if (b.kind === 'each') return `for each ${b.item}`;
  const condition = b.condition.replace(/\s+/g, ' ').trim();
  const text = condition.length > MAX_SHORT ? `${condition.slice(0, MAX_SHORT)}…` : condition;
  return `${b.kind === 'until' ? 'until' : part === 'else' ? 'if not:' : 'if'} ${text}`;
}

/** Whether a step may be left out: it is in one of two branches, or in a loop over a list that can be empty. */
export const canBeSkipped = (flow: FlowNode[], id: string): boolean => (around(flow, id) ?? []).some(({ block }) => block.kind !== 'until');

/** The steps that are done for sure when the work comes to this step or block. */
export function sureBefore(w: Workflow, key: string): Step[] {
  const flow = flowOf(w);
  const outer = around(flow, key);
  if (!outer) return [];
  // What the steps of a loop with a condition made is there after it, as they are done at least once.
  const sure = (nodes: FlowNode[]): string[] => nodes.flatMap((n) => (!isBlock(n) ? [n.step] : n.kind === 'until' ? sure(n.do) : []));
  const before = [...outer.map((x) => x.block.id), key].flatMap((k) => {
    const place = placeOf(flow, k)!;
    return sure(nodesAt(flow, place)!.slice(0, place.at));
  });
  return before.flatMap((id) => w.steps.find((s) => s.id === id) ?? []);
}

/** The lists that are there for sure then. */
export const listsBefore = (w: Workflow, key: string): string[] => sureBefore(w, key).flatMap((s) => s.makes || []);

/** The steps that this one can go back to: earlier ones beside it or beside a block around it, so that no way leads into a block. */
export function backTargets(w: Workflow, id: string): Step[] {
  const flow = flowOf(w);
  const path = (key: string) => (around(flow, key) ?? []).map((x) => `${x.block.id}.${x.part}`);
  const own = path(id);
  return w.steps
    .slice(
      0,
      w.steps.findIndex((s) => s.id === id),
    )
    .filter((s) => path(s.id).every((p, i) => p === own[i]));
}

/** After a step, or at the beginning, the steps that can come next. `end`: the work can also be over then. */
export function nextSteps(flow: FlowNode[], id?: string): { steps: string[]; end: boolean } {
  type Then = () => Set<string>;
  const END = '';
  const all = (...sets: Set<string>[]) => new Set(sets.flatMap((s) => [...s]));
  const from = (nodes: FlowNode[], at: number, after: Then): Set<string> => {
    const n = nodes[at];
    if (!n) return after();
    const rest = () => from(nodes, at + 1, after);
    if (!isBlock(n)) return new Set([n.step]);
    if (n.kind === 'if') return all(from(n.do, 0, rest), from(n.else, 0, rest));
    return n.kind === 'until' ? from(n.do, 0, rest) : all(from(n.do, 0, rest), rest());
  };
  const search = (nodes: FlowNode[], after: Then): Set<string> | undefined => {
    for (const [at, n] of nodes.entries()) {
      const rest = () => from(nodes, at + 1, after);
      if (!isBlock(n)) {
        if (n.step === id) return rest();
        continue;
      }
      // At the end of a round it can begin again.
      const then =
        n.kind === 'if'
          ? rest
          : () =>
              all(
                from(n.do, 0, () => new Set<string>()),
                rest(),
              );
      for (const p of partsOf(n)) {
        const found = search(p.nodes, then);
        if (found) return found;
      }
    }
    return undefined;
  };
  const over: Then = () => new Set([END]);
  const found = (id === undefined ? from(flow, 0, over) : search(flow, over)) ?? over();
  const order = stepsIn(flow);
  return { steps: order.filter((s) => found.has(s)), end: found.has(END) };
}
