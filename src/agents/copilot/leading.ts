import type { LeadWords } from '@antiphon/shared/workflows/brief';

/** How Copilot's own agents are started, as of version 1.0.129. */
export const COPILOT_LEADS: LeadWords = {
  id: 'copilot',
  start: 'Start agents with the `task` tool. Put the name given here in `agent_type`, exactly as written, and leave the model out.',
  call: '`task` call',
  ask: 'the `ask_user` tool',
  claudeTools: false,
  // It has the first one under a name of its own, and nothing like the second.
  agents: {
    Explore: { name: 'explore' },
    Plan: { name: 'general-purpose', task: 'Only study and plan: do not change any files.' },
  },
};
