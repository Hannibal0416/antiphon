import type { LeadWords } from '@antiphon/shared/workflows/brief';

/** How OpenCode starts agents, as of version 2.7. */
export const OPENCODE_LEADS: LeadWords = {
  id: 'opencode',
  start:
    'Start agents with the `subagent` tool. As `agent`, use `explore` for the agent of that name and `general` for all others, and leave the model out. As `description`, use the number of the step and the name of the agent as given here, such as "Step 2: code-reviewer". The call returns at once, and the report comes later by itself, in a message with `background-result`: when nothing else is left to do until then, end your turn, and you go on when the report is there. Do not look for it, and do not start the next step before.',
  call: '`subagent` call',
  ask: 'the `question` tool',
  claudeTools: false,
  numbered: true,
  byFile: true,
  agents: {
    Explore: { name: 'explore', task: 'Only look and report: do not change any files.' },
    Plan: { name: 'Plan', task: 'Only study and plan: do not change any files.' },
  },
};
