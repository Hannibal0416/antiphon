import { around, blocksIn, canBeSkipped, nextSteps, stepsIn } from '../workflows/flow';
import type { Run, RunAgent, RunHook, RunItem } from './api';
import { lostAgents } from './lost';

/** Where a run is that has conditions and loops. Without any, its steps are simply done one after the other. */
type Going = Pick<Run, 'steps' | 'flow' | 'at'>;

const idOf = (run: Going, step: number) => run.steps[step]?.id ?? '';
const indexOf = (run: Going, id: string) => run.steps.findIndex((s) => s.id === id);

/** The loops over a list around a step, the outermost first. */
const loopsAround = (run: Going, step: number) => (around(run.flow ?? [], idOf(run, step)) ?? []).flatMap(({ block }) => (block.kind === 'each' ? [block] : []));

/** Of an agent's title, such as "Step 3 (task 4 of 10): build", or "Step 3 task 4 of 10 developer" of Codex, which allows no signs. */
export function itemsOf(title: string, run: Going, step: number): RunItem[] | undefined {
  const plain = (text: string) => text.toLowerCase().replace(/[-_\s]+/g, ' ');
  const items = loopsAround(run, step).flatMap(({ item: name }): RunItem[] => {
    const found = new RegExp(`\\b${plain(name).replace(/[^a-z0-9 ]/g, '')} (\\d+) ?(?:of|/) ?(\\d+)\\b`).exec(plain(title));
    return found ? [{ name, at: Number(found[1]), of: Number(found[2]) }] : [];
  });
  return items.length ? items : undefined;
}

/** "task 4 of 10" */
export const itemText = (items: RunItem[]): string => items.map((i) => `${i.name} ${i.at} of ${i.of}`).join(', ');

/** The title of an agent without the step and the items in front: "build the login page". */
export const withoutStep = (title: string): string => title.replace(/^step \d+\s*(?:\([^)]*\))?\s*[:.-]?\s*/i, '');

/** The items it is at now, as its last agent had them. */
export function itemsNow(run: Going & Pick<Run, 'agents'>): RunItem[] {
  const last = run.agents.filter((a) => a.items).at(-1)?.items ?? [];
  const names = loopsAround(run, run.at).map((b) => b.item);
  return last.filter((i) => names.includes(i.name));
}

/** What the commands after the steps said last, one for each of them and each item. */
export function lastHooks(run: Pick<Run, 'hooks'>): RunHook[] {
  const last = new Map<string, RunHook>();
  for (const h of run.hooks ?? []) last.set(JSON.stringify([h.step, h.items, h.command]), h);
  return [...last.values()];
}

/** For a lead that goes on with the work and may not have heard of them. */
export function failedHooksNote(run: Pick<Run, 'hooks'>): string {
  const failed = lastHooks(run).filter((h) => h.state === 'failed');
  return failed.map((h) => `After step ${h.step + 1}${h.items ? ` (${itemText(h.items)})` : ''}, \`${h.command}\` failed when Antiphon last ran it: ${h.problem}.`).join(' ');
}

/** ", task 4 of 10", to put after the step that it is at. */
export const itemPart = (run: Going & Pick<Run, 'agents'>): string =>
  itemsNow(run)
    .map((i) => `, ${itemText([i])}`)
    .join('');

/** "Step 3 of 5: Build, task 4 of 10". Empty before the first one. */
export function stepText(run: Going & Pick<Run, 'agents'>): string {
  const step = run.steps[run.at];
  return step ? `Step ${run.at + 1} of ${run.steps.length}: ${step.title}${itemPart(run)}` : '';
}

/** Whether the work can be over once this step is done: nothing has to come after it. */
export function canBeOver(run: Going & Pick<Run, 'agents'>): boolean {
  if (!run.flow) return run.steps.length > 0 && run.at === run.steps.length - 1;
  return run.at >= 0 && nextSteps(run.flow, idOf(run, run.at)).end && itemsNow(run).every((i) => i.at >= i.of);
}

/** The approval that a question to the user can be about. */
export function nextApproval(run: Going): number | undefined {
  const next = run.flow ? nextSteps(run.flow, run.at < 0 ? undefined : idOf(run, run.at)).steps.map((id) => indexOf(run, id)) : [run.at + 1];
  return next.find((i) => run.steps[i] && !run.steps[i].agents.length);
}

/** Whether the work went past this step without doing it, as a condition or an empty list allows. */
export const isSkipped = (run: Pick<Run, 'steps' | 'flow' | 'at' | 'seen' | 'state'>, step: number): boolean =>
  !!run.flow && (step < run.at || run.state === 'done') && !run.seen?.includes(step) && canBeSkipped(run.flow, idOf(run, step));

/** "1 to 3, 5 and 6" */
export function ranges(numbers: number[]): string {
  const parts: [number, number][] = [];
  for (const n of [...new Set(numbers)].sort((a, b) => a - b)) {
    const last = parts.at(-1);
    if (last && last[1] === n - 1) last[1] = n;
    else parts.push([n, n]);
  }
  const words = parts.flatMap(([a, b]) => (b - a > 1 ? [`${a} to ${b}`] : a === b ? [`${a}`] : [`${a}`, `${b}`]));
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? '');
}

export interface LoopProgress {
  item: string;
  /** What the list is called; empty for one in the request. */
  list: string;
  of: number;
  /** All steps of these are done. */
  done: number[];
  /** Something stopped their agents, and nobody did the work later. */
  missing: number[];
  /** The one it is at, or was at when the run stopped. */
  now?: number;
  /** What the step that made the list reported, which begins with the list. */
  report?: string;
  agents: RunAgent[];
}

/** How far each loop over a list is, but not of those inside another one, which begin again with each of its items. */
export function loopsOf(run: Pick<Run, 'steps' | 'flow' | 'at' | 'agents' | 'others' | 'nothingMissing' | 'state'>): LoopProgress[] {
  const { flow } = run;
  if (!flow) return [];
  const lost = lostAgents(run);
  return blocksIn(flow).flatMap((b): LoopProgress[] => {
    if (b.kind !== 'each' || around(flow, b.id)!.some((x) => x.block.kind === 'each')) return [];
    const inside = new Set(stepsIn(b.do).map((id) => indexOf(run, id)));
    const maker = b.list ? run.steps.findIndex((s) => s.makes === b.list) : -1;
    const made = run.agents.filter((a) => a.step === maker);
    // If the list was made again, only what came after that is about the one that counts.
    const since = Math.max(-1, ...made.map((a) => a.started));
    const itemOf = (a: RunAgent) => a.items?.find((i) => i.name === b.item);
    const agents = run.agents.filter((a) => a.step !== undefined && inside.has(a.step) && a.started >= since && itemOf(a));
    if (!agents.length) return [];
    const latest = itemOf(agents.at(-1)!)!;
    const now = run.state !== 'done' && inside.has(run.at) ? latest.at : undefined;
    const missing = [...new Set(lost.filter((a) => agents.includes(a)).map((a) => itemOf(a)!.at))].filter((at) => at !== now);
    const done = [...new Set(agents.map((a) => itemOf(a)!.at))].filter((at) => at !== now && !missing.includes(at));
    const report = made.filter((a) => a.report).at(-1)?.report;
    return [{ item: b.item, list: b.list, of: latest.of, done, missing, now, ...(report && { report }), agents }];
  });
}

/**
 * For a lead that goes on after its conversation was summarized or stopped, or that takes over. Without this, it may do
 * finished items again, which is the most expensive mistake it can make. Empty without such a loop.
 */
export function loopNote(run: Parameters<typeof loopsOf>[0]): string {
  return loopsOf(run)
    .map((l) => {
      const is = (n: number[]) => (n.length === 1 ? 'is' : 'are');
      const parts = [
        l.done.length && `${ranges(l.done)} ${is(l.done)} done`,
        l.missing.length && `${ranges(l.missing)} ${is(l.missing)} missing, as something stopped the agents`,
        l.now !== undefined && `${l.now} is the one it is at, in step ${run.at + 1}`,
      ].filter(Boolean);
      const list = l.report ? `\nWhat the step that made the list \`${l.list}\` reported:\n${l.report}` : '';
      return `Of the ${l.of} items of “For each ${l.item}”: ${parts.join('; ')}. Do no item again that is done.${list}`;
    })
    .join('\n\n');
}
