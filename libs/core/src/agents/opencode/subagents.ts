import type { SubagentRules } from '../acp/subagents';

/**
 * OpenCode's subagents have sessions of their own and always go on in the background (version 2.7); `news.ts` reads what it
 * says about them. The lead of a workflow is told to describe one as "Step 2: name of the agent".
 */
export const opencodeSubagents: SubagentRules = {
  from: () => undefined,
  task: () => undefined,
  background: () => undefined,
  ended: () => undefined,
  child({ title }) {
    const name = title?.trim() || 'Subagent';
    return { title: name, type: /^step \d+(?:\s*\([^)]*\))?:\s*(.+)/i.exec(name)?.[1] || 'subagent' };
  },
};
