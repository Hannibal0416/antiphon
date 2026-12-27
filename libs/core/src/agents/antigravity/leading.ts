import type { LeadWords } from '@antiphon/shared/workflows/brief';

/** How Antigravity starts agents, as of version 1.6.2. */
export const ANTIGRAVITY_LEADS: LeadWords = {
  id: 'antigravity',
  start:
    'Start agents with the `invoke_subagent` tool, with `self` as `TypeName`. As `Role`, use the number of the step and the name of the agent as given here, such as "Step 2: code-reviewer". They report to you by themselves: wait until they have, and do not end your turn before. A message without a tool call ends your turn, and then nothing happens: when you show the plan or say that a step starts, make the call in that same message. Nobody else sees when a usage limit or an error stops one of them: if one ends without the result you asked for, name it, and what is missing because of that, in your summary at the end.',
  call: '`invoke_subagent` call',
  ask: 'the `ask_question` tool',
  claudeTools: false,
  numbered: true,
  byFile: true,
  agents: {
    Explore: { name: 'Explore', task: 'Only look and report: do not change any files.' },
    Plan: { name: 'Plan', task: 'Only study and plan: do not change any files.' },
  },
};
