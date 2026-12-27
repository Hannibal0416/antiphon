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

const short = (name: string) => name.split(':').at(-1)!.toLowerCase();

/**
 * Of agents that belong together, those that failed for a known reason and whose work nobody did later. Each later
 * agent of the same role makes up for one of them, also while it still works.
 */
export function notMadeUpFor(agents: RunAgent[]): RunAgent[] {
  const free = new Set(agents.filter((a) => a.status === 'completed' || a.status === 'running'));
  const failed = agents.filter((a) => a.status === 'failed' && a.failure).sort((a, b) => a.started - b.started);
  return failed.filter((f) => {
    const later = [...free].filter((a) => a.started > (f.ended ?? f.started) && (a.id === f.id || short(a.name) === short(f.name)));
    const found = later.find((a) => a.id === f.id) ?? later.find((a) => a.title === f.title) ?? later[0];
    if (found) free.delete(found);
    return !found;
  });
}

/** The agents of a run whose work is missing, because something stopped them and nobody did it later. */
export function lostAgents(run: Pick<Run, 'agents' | 'others'>): RunAgent[] {
  const steps = new Set(run.agents.map((a) => a.step));
  return [...[...steps].flatMap((step) => notMadeUpFor(run.agents.filter((a) => a.step === step))), ...(run.others ?? [])];
}

/** Whether a step has no result at all: agents of its last round are lost, and no other agent of that round finished. */
export function hasNoResult(run: Pick<Run, 'agents' | 'others'>, step: number, lost = lostAgents(run)): boolean {
  const here = lost.filter((a) => a.step === step);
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
