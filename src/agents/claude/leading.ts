import type { LeadWords } from '../../workflows/brief';

/** How Claude Code's own agents are started. */
export const CLAUDE_LEADS: LeadWords = {
  id: 'claude',
  start:
    'Start agents with the Agent tool. Put the name given here in `subagent_type`, exactly as written. Where a model or effort is given, the user chose it: pass it as `model` or `effort`. Otherwise leave these out.',
  call: 'Agent call',
  ask: 'AskUserQuestion',
  claudeTools: true,
};
