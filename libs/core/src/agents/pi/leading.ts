import type { LeadWords } from '@antiphon/shared/workflows/brief';

/** How Pi starts agents, with the tool that Antiphon gives it in helpers/pi. */
export const PI_LEADS: LeadWords = {
  id: 'pi',
  start:
    'Start agents with the `antiphon_subagent` tool, and leave `agent` out. As `description`, use the number of the step and the name of the agent as given here, such as "Step 2: code-reviewer". You get the report as the result of the call.',
  call: '`antiphon_subagent` call',
  ask: 'the `antiphon_question` tool',
  claudeTools: false,
  numbered: true,
  byFile: true,
  agents: {
    Explore: { name: 'Explore', task: 'Only look and report: do not change any files.' },
    Plan: { name: 'Plan', task: 'Only study and plan: do not change any files.' },
  },
};
