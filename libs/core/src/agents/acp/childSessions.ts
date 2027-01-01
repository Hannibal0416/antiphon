import type { SubagentRules } from './subagents';

/**
 * For agents whose subagents have sessions of their own, and say themselves when they start and end. What is known of one is
 * its title. The lead of a workflow is told to call one "Step 2: name of the agent".
 */
export const childSessions: SubagentRules = {
  from: () => undefined,
  task: () => undefined,
  background: () => undefined,
  ended: () => undefined,
  child({ title }) {
    const name = title?.trim() || 'Subagent';
    return { title: name, type: /^step \d+(?:\s*\([^)]*\))?:\s*(.+)/i.exec(name)?.[1] || 'subagent' };
  },
};
