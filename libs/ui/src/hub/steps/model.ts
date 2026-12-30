import type { ListedRun, RunAgent, RunState } from '@antiphon/shared/runs/api';
import { hasNoResult, lostAgents } from '@antiphon/shared/runs/lost';
import { isSkipped, itemText } from '@antiphon/shared/runs/progress';

/** ready: nothing runs, it is only shown. next: its turn comes. live: works now. you: waits for the user. */
export type StepState = 'ready' | 'next' | 'live' | 'you' | 'done' | 'stopped' | 'failed';
export interface StepNode {
  key: string;
  name: string;
  about: string;
  /** For the tooltip. */
  more?: string;
  state: StepState;
  /** A click opens something. */
  opens?: boolean;
}
/** The steps of a workflow or a run with their agents, whatever they look like. */
export interface StepsModel {
  key: string;
  lead: StepNode;
  steps: { node: StepNode; agents: StepNode[] }[];
}

/** The line that leads to it. */
export const lineTo = (n: StepNode): 'live' | 'done' | '' => (n.state === 'live' ? 'live' : n.state === 'next' || n.state === 'ready' ? '' : 'done');

export const shortName = (name: string) => name.split(':').at(-1) || 'Agent';
const same = (a: string, b: string) => shortName(a).toLowerCase() === shortName(b).toLowerCase();

const NOW: Record<RunState, StepState> = { queued: 'next', working: 'live', waiting: 'you', suspended: 'stopped', aborted: 'stopped', failed: 'failed', done: 'done' };
const AGENT: Record<RunAgent['status'], StepState> = { running: 'live', completed: 'done', failed: 'failed', stopped: 'stopped' };

interface Words {
  lead: string;
  /** Of the step that is worked on, such as "Your turn". */
  now: string;
  agent(a: RunAgent): string;
  /** Without an agent it is about the lead. */
  opens(a?: RunAgent): boolean;
}
const sameItem = (a: RunAgent, b: RunAgent) => JSON.stringify(a.items) === JSON.stringify(b.items);
export const agentKey = (a: RunAgent) => `${a.id} ${a.started}`;

/** The number of the step an agent worked on, or -1. */
export const stepOf = (r: ListedRun, agent: RunAgent): number =>
  // Runs from before steps were noted: the first step that has this agent.
  agent.step ?? r.steps.findIndex((s) => s.agents.some((name) => same(name, agent.name)));

/** The way of a run, with the agents that worked on each step and those that still will. */
export function runModel(r: ListedRun, words: Words): StepsModel {
  const found = r.steps.map((): { agent: RunAgent; times: number }[] => []);
  for (const agent of r.agents) {
    const list = found[stepOf(r, agent)];
    if (!list) continue;
    // Sent back to do it again, unlike two at the same time.
    const before = list.findIndex((x) => same(x.agent.name, agent.name) && x.agent.by === agent.by && x.agent.ended !== undefined && x.agent.ended <= agent.started);
    // The next item of a loop isn't the same work again.
    if (before >= 0) list[before] = { agent, times: sameItem(agent, list[before].agent) ? list[before].times + 1 : 1 };
    else list.push({ agent, times: 1 });
  }
  const lost = lostAgents(r);
  return {
    key: r.id,
    lead: { key: 'lead', name: 'Team lead', about: words.lead, state: r.at < 0 && r.state === 'working' ? 'live' : 'ready', opens: words.opens() },
    steps: r.steps.map((s, i) => {
      const over = r.state === 'done' || i < r.at;
      // The lead went on without it, which doesn't make it done.
      const empty = over && hasNoResult(r, i, lost);
      const skipped = isSkipped(r, i);
      const state = skipped ? 'next' : empty ? 'failed' : over ? 'done' : i === r.at ? NOW[r.state] : 'next';
      const agents = found[i].map(({ agent: a, times }): StepNode => ({
        key: agentKey(a),
        name: shortName(a.name),
        about: [a.by, a.items && itemText(a.items), words.agent(a), times > 1 && `${times}×`].filter(Boolean).join(' · '),
        more: a.title,
        state: AGENT[a.status],
        opens: words.opens(a),
      }));
      if (!over) {
        const there = found[i].map((x) => x.agent.name);
        s.agents.forEach((name, n) => {
          const at = there.findIndex((x) => same(x, name));
          if (at >= 0) there.splice(at, 1);
          else agents.push({ key: `${i}.${n}`, name: shortName(name), about: 'Not started', state: 'next' });
        });
      }
      const about = skipped
        ? 'Skipped'
        : empty
          ? 'No result'
          : over
            ? lost.some((a) => a.step === i)
              ? 'Part of it is missing'
              : 'Done'
            : i === r.at
              ? words.now
              : s.agents.length
                ? 'Next'
                : 'Next, by you';
      return { node: { key: `step.${i}`, name: `${i + 1}. ${s.title}`, about, state }, agents };
    }),
  };
}
