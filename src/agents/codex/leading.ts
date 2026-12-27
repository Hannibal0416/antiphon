import type { LeadWords } from '@antiphon/shared/workflows/brief';

/** How Codex starts agents, as of version 0.179. */
export const CODEX_LEADS: LeadWords = {
  id: 'codex',
  start:
    'Start agents with the `spawn_agent` tool: the user has asked for them by choosing this workflow. Set `fork_turns` to `none`, and leave the model and effort out. As `task_name`, use the number of the step and the name of the agent in small letters, with underscores, such as `step_2_code_reviewer`; if one step starts the same agent twice, add a number at the end. Wait for their reports with `wait_agent`.',
  call: '`spawn_agent` call',
  ask: 'a plain question at the end of your turn',
  claudeTools: false,
  numbered: true,
  byFile: true,
  agents: {
    Explore: { name: 'explorer', task: 'Only look and report: do not change any files.' },
    Plan: { name: 'planner', task: 'Only study and plan: do not change any files.' },
    'general-purpose': { name: 'worker' },
  },
};
