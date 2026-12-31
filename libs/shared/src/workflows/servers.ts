import type { AgentId } from '../agents/common/abilities';
import type { Member, Workflow } from './api';

/**
 * Who in a workflow gets which MCP servers. They add up: an agent has its own, those of its step, and those of the lead,
 * whose servers are for the whole team.
 */
export interface ServerPlan {
  lead: string[];
  /** For each step, also one without any. */
  steps: { agent: string; by?: AgentId; mcp: string[] }[][];
}

const all = (...lists: (string[] | undefined)[]): string[] => [...new Set(lists.flatMap((l) => l ?? []))];

/** Undefined if the workflow uses none. */
export function serverPlan(w: Pick<Workflow, 'lead' | 'steps'>): ServerPlan | undefined {
  const lead = all(w.lead.mcp);
  const steps = w.steps.map((s) => s.members.map((m) => ({ agent: m.agent, ...(m.by && { by: m.by }), mcp: all(m.mcp, s.mcp, lead) })));
  const plan = { lead, steps };
  return allServers(plan).length ? plan : undefined;
}

export const allServers = (plan: ServerPlan | undefined): string[] => (plan ? all(plan.lead, ...plan.steps.flat().map((m) => m.mcp)) : []);

/** Those that the conversation of the lead needs: its subagents can only use what it has itself. */
export const inLead = (plan: ServerPlan | undefined): string[] =>
  plan
    ? all(
        plan.lead,
        ...plan.steps
          .flat()
          .filter((m) => !m.by)
          .map((m) => m.mcp),
      )
    : [];

/** For an agent with a conversation of its own. `step` counts from 1; 0 if nobody said which one it is. */
export function forHelper(plan: ServerPlan | undefined, step: number, agent: string, by: AgentId): string[] {
  if (!plan) return [];
  const there = (step ? (plan.steps[step - 1] ?? []) : plan.steps.flat()).filter((m) => m.agent === agent);
  const same = there.filter((m) => m.by === by);
  return all(plan.lead, ...(same.length ? same : there).map((m) => m.mcp));
}

/** Whether the lead (without `agent`) or one of its subagents may use it. Which step it works on isn't known there. */
export const mayUse = (plan: ServerPlan, server: string, agent?: string): boolean =>
  plan.lead.includes(server) || (agent !== undefined && plan.steps.flat().some((m) => !m.by && m.agent === agent && m.mcp.includes(server)));

/** The agents with those of their step, for what is told about each one. */
export const withStepServers = (members: Member[], ofStep: string[] | undefined): Member[] => (ofStep?.length ? members.map((m) => ({ ...m, mcp: all(m.mcp, ofStep) })) : members);
