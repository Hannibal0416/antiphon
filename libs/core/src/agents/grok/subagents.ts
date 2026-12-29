import type { SubagentRules } from '../acp/subagents';

/**
 * Grok's subagents have sessions of their own (Grok Build 1.0.116), and `extensions.ts` reads what it says about them.
 * The lead of a workflow is told to describe one as "Step 2: name of the agent".
 */
export const grokSubagents: SubagentRules = {
  from: () => undefined,
  task: () => undefined,
  background: () => undefined,
  ended: () => undefined,
  child({ title, description }) {
    const name = title?.trim() || 'Subagent';
    const role = /^step \d+(?:\s*\([^)]*\))?:\s*(.+)/i.exec(name)?.[1];
    return { title: name, type: role || description?.trim() || 'subagent' };
  },
  starts: ({ rawInput }) => typeof rawInput === 'object' && rawInput.variant === 'Task',
};
