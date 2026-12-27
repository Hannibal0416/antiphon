import type { LeadWords } from '@antiphon/shared/workflows/brief';

/** How Grok starts agents, as of version 1.0.116. */
export const GROK_LEADS: LeadWords = {
  id: 'grok',
  start:
    'Start agents with the `spawn_subagent` tool, with `background` set to `false`, so that you get their reports as the results of these calls. Leave `subagent_type`, `isolation` and the model out. As `description`, use the number of the step and the name of the agent as given here, such as "Step 2: code-reviewer". If a call ends before the agent is done, wait for its report with `get_command_or_subagent_output`.',
  call: '`spawn_subagent` call',
  ask: 'the `ask_user_question` tool',
  claudeTools: false,
  numbered: true,
  byFile: true,
  agents: {
    Explore: { name: 'Explore', task: 'Only look and report: do not change any files.' },
    Plan: { name: 'Plan', task: 'Only study and plan: do not change any files.' },
  },
};
