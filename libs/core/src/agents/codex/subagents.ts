import type { SubagentRules } from '../acp/subagents';

/**
 * Codex's subagents have sessions of their own (codex-acp 2.17). They are named
 * after the `task_name` that the lead chose, such as "Step 2 code reviewer".
 */
export const codexSubagents: SubagentRules = {
  from: () => undefined,
  task: () => undefined,
  background: () => undefined,
  ended: () => undefined,
  child({ title, description }) {
    const name = title?.trim() || 'Subagent';
    const role = name
      .replace(/^step \d+\s*/i, '')
      // The items of the loops it is in, such as "task 4 of 10".
      .replace(/^(?:[a-z][a-z0-9 ]*? \d+ of \d+\s*)+/i, '')
      .replace(/\s+\d+$/, '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-');
    return { title: name, type: description?.trim() || role || 'subagent' };
  },
};
