import { z } from 'zod';
import type { Block, FlowNode } from '@antiphon/shared/workflows/api';
import { newBlock } from '@antiphon/shared/workflows/flow';

/**
 * Conditions and loops as an agent writes them: beside the steps, by their numbers, and not around them. Steps inside of steps would
 * need a schema that contains itself, and not every agent takes a tool with such a one.
 */
export const AroundSteps = z.object({
  kind: z.enum(['if', 'repeat_until', 'for_each']),
  first: z.number().int().describe('Number of the first step in it; the first step is 1'),
  last: z.number().int().describe('Number of the last step in it, those of the other branch included'),
  condition: z.string().optional().describe('For if and repeat_until: what the team lead judges, as a statement that is true or not, such as "the build fails"'),
  else_from: z.number().int().optional().describe('For if: number of the first step to do instead when it is not true. The steps before it are for when it is true'),
  item: z.string().optional().describe('For for_each: what one item is called, such as "task". The texts of its steps can then say {task}'),
  list: z.string().optional().describe('For for_each: the list, as an earlier step has it in `makes`. Left out for a list in the request of the user'),
  max: z.number().int().optional().describe('For repeat_until at most how many rounds, 1 to 10; for for_each at most how many items, 1 to 50'),
});
export type AroundSteps = z.infer<typeof AroundSteps>;

export const MAKES = 'The name of a list that this step gives, such as "tasks", for a for_each that comes later';

/** What an agent is told about them, in the text about making a workflow. */
export const ABOUT_BLOCKS =
  "Steps are done one after the other. Only if the work needs it, put a condition or a loop around some of them with `blocks`, by the numbers of the steps: `if`, with other steps for when it is not true (`else_from`); `repeat_until`; or `for_each`, for the same steps for every item of a list, such as the tasks of a plan. The step that writes the list names it in `makes`. The team lead judges the conditions, so word them so that they can be seen from the agents' reports. Every round and every item costs tokens again.";

/** Puts the blocks around the steps `ids`. Of two around the same steps, the first one is the outer one. */
export function arrange(ids: string[], blocks: AroundSteps[]): FlowNode[] | undefined {
  if (!blocks.length) return undefined;
  for (const b of blocks) {
    if (b.first < 1 || b.last > ids.length || b.first > b.last) throw new Error(`${named(b)} there are only the steps 1 to ${ids.length}`);
    if (b.else_from !== undefined && (b.kind !== 'if' || b.else_from <= b.first || b.else_from > b.last))
      throw new Error(`${named(b)} else_from is only for an if, and has to be one of its steps after the first`);
  }
  const waiting = [...blocks.entries()].sort(([, a], [, b]) => b.last - b.first - (a.last - a.first));
  const list = (first: number, last: number): FlowNode[] => {
    const nodes: FlowNode[] = [];
    for (let at = first; at <= last; at++) {
      const found = waiting.findIndex(([, b]) => b.first === at && b.last <= last);
      if (found < 0) {
        nodes.push({ step: ids[at - 1] });
        continue;
      }
      const [[n, b]] = waiting.splice(found, 1);
      nodes.push(blockOf(b, `b${n + 1}`, list));
      at = b.last;
    }
    return nodes;
  };
  const flow = list(1, ids.length);
  if (waiting.length) throw new Error(`${named(waiting[0][1])} it is only partly inside another one, or in both of its branches. One has to be completely inside the other, or beside it`);
  return flow;
}

function blockOf(b: AroundSteps, id: string, list: (first: number, last: number) => FlowNode[]): Block {
  if (b.kind === 'if') {
    const until = (b.else_from ?? b.last + 1) - 1;
    return { id, kind: 'if', condition: b.condition ?? '', do: list(b.first, until), else: list(until + 1, b.last) };
  }
  const inside = { do: list(b.first, b.last), ...(b.max !== undefined && { max: b.max }) };
  if (b.kind === 'repeat_until') return { ...newBlock('until', id), condition: b.condition ?? '', ...inside } as Block;
  return { ...newBlock('each', id), item: b.item ?? 'item', list: b.list ?? '', ...inside } as Block;
}

const named = (b: AroundSteps) => `the ${b.kind} around the steps ${b.first} to ${b.last}:`;
