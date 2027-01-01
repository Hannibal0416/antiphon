import { antigravity } from './antigravity/antigravity';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent } from './common/agent';
import { claude } from './claude/claude';
import { codex } from './codex/codex';
import { copilot } from './copilot/copilot';
import { grok } from './grok/grok';
import { opencode } from './opencode/opencode';
import { pi } from './pi/pi';

/** The agents the user can choose from. */
export const agents: Record<AgentId, CodingAgent> = { claude, copilot, codex, antigravity, grok, opencode, pi };
