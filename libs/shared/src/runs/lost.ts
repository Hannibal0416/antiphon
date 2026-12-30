import type { Failure, Run, RunAgent } from './api';

/**
 * A usage limit, a sign-in and the like can stop an agent while the lead goes on without it, and the lead's turn then
 * ends as if all went well. So this looks at the agents themselves.
 */

/** What stopped agents, after "3 agents". */
export const WHY: Record<Failure['kind'], string> = {
  limit: 'reached the token limit (429)',
  signIn: 'could not sign in',
  billing: 'stopped over a problem with the billing of the account',
  server: "stopped because the agent's service is overloaded or has a problem",
  // Some programs only say that a subagent failed.
  other: "failed, and their program didn't say why (a token limit is one possible reason)",
};

/** After what stopped them. The lead may have done their work itself, which can't be seen here. */
export const NOT_DONE_SINCE = 'no other agent has done their work since';

const short = (name: string) => name.split(':').at(-1)!.toLowerCase();
const words = (title: string) => title.trim().toLowerCase();
/** Not of two items of a loop. The lead may not have said which one it is. */
const sameItem = (a: RunAgent, b: RunAgent) => !a.items || !b.items || JSON.stringify(a.items) === JSON.stringify(b.items);
const sameWork = (a: RunAgent, b: RunAgent) => a.id === b.id || (short(a.name) === short(b.name) && words(a.title) === words(b.title));

/**
 * Of agents that belong together, the pieces of work that agents failed at for a known reason and that nobody did later,
 * each as the last agent that tried it. An agent with the same role and title that starts after one has failed tries the
 * same piece again, but never of another item in a loop. A later agent makes up for the piece of its title, whatever its role is, or else for one piece of
 * its role, also while it still works.
 */
export function notMadeUpFor(agents: RunAgent[]): RunAgent[] {
  const after = (a: RunAgent, f: RunAgent) => a.started > (f.ended ?? f.started);
  const inOrder = [...agents].sort((a, b) => a.started - b.started);
  const pieces: RunAgent[] = [];
  for (const a of inOrder) {
    if (a.status !== 'failed' || !a.failure) continue;
    const again = pieces.findIndex((f) => sameItem(a, f) && sameWork(a, f) && after(a, f));
    if (again < 0) pieces.push(a);
    else pieces[again] = a;
  }
  const free = new Set(inOrder.filter((a) => a.status === 'completed' || a.status === 'running'));
  // Those that clearly do the same work come first, so that no other piece takes them.
  const fits: ((a: RunAgent, f: RunAgent) => boolean)[] = [sameWork, (a, f) => words(a.title) === words(f.title), (a, f) => short(a.name) === short(f.name)];
  return fits.reduce(
    (missing, isIt) =>
      missing.filter((f) => {
        const found = [...free].find((a) => after(a, f) && sameItem(a, f) && isIt(a, f));
        if (found) free.delete(found);
        return !found;
      }),
    pieces,
  );
}

type Agents = Pick<Run, 'agents' | 'others' | 'nothingMissing'>;

/** The agents of a run whose work is missing, because something stopped them and nobody did it later: one for each piece of work. */
export function lostAgents(run: Agents): RunAgent[] {
  if (run.nothingMissing) return [];
  const steps = new Set(run.agents.map((a) => a.step));
  return [...[...steps].flatMap((step) => notMadeUpFor(run.agents.filter((a) => a.step === step))), ...(run.others ?? [])];
}

/** Whether a step has no result at all: agents of it are lost, and none of it finished. */
export function hasNoResult(run: Agents, step: number, lost = lostAgents(run)): boolean {
  return lost.some((a) => a.step === step) && !run.agents.some((a) => a.step === step && a.status === 'completed');
}

/** Whether a step came to a halt: agents of it are lost, and none of it has finished since they began. */
export function cameToAHalt(run: Agents, step: number, lost = lostAgents(run)): boolean {
  const all = lost.filter((a) => a.step === step);
  // Of a loop, only the item it is at now: it went on after the others.
  const last = all.reduce<RunAgent | undefined>((l, a) => (l && l.started > a.started ? l : a), undefined);
  const here = all.filter((a) => sameItem(a, last!));
  if (!here.length) return false;
  const began = Math.min(...here.map((a) => a.started));
  return !run.agents.some((a) => a.step === step && a.status === 'completed' && (a.ended ?? a.started) >= began);
}

/** Such as "3 agents reached the token limit (429)". `who`: what they are called there. */
export function lostText(lost: RunAgent[], who: (n: number) => string = (n) => `${n} ${n === 1 ? 'agent' : 'agents'}`): string {
  const kinds = [...new Set(lost.map((a) => a.failure!.kind))];
  return kinds.map((kind) => `${who(lost.filter((a) => a.failure!.kind === kind).length)} ${WHY[kind]}`).join(', and ');
}

/** The failure of a run that has to stop because of them. A limit counts first, as the run can go on after it. */
export function failureOfLost(lost: RunAgent[]): Failure {
  const kind = lost.some((a) => a.failure!.kind === 'limit') ? 'limit' : lost[0].failure!.kind;
  const same = lost.filter((a) => a.failure!.kind === kind);
  const resetsAt = Math.max(0, ...same.map((a) => a.failure!.resetsAt ?? 0));
  return { kind, ...(resetsAt && { resetsAt }), agents: same.length };
}

/** That it is over, in one sentence: "is done", but not without a word about work that is missing. */
export function doneText(run: Agents): string {
  const lost = lostAgents(run);
  return `is done${lost.length ? `, but ${lostText(lost)}, and ${NOT_DONE_SINCE}` : ''}`;
}

/** What happened to a run in the background, after its name. */
export function newsOf(run: Pick<Run, 'state' | 'problem'> & Agents): string {
  if (run.state === 'done') return doneText(run);
  if (run.state === 'failed') return `failed${run.problem ? `: ${run.problem}` : ''}`;
  return 'is waiting for you';
}
