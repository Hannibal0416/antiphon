import { antigravityFiles } from './antigravity/files';
import { claudeFiles } from './claude/files';
import { codexFiles } from './codex/files';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { AgentFiles, CopyFiles } from './common/files';
import { copilotFiles } from './copilot/files';
import { grokFiles } from './grok/files';
import { opencodeFiles } from './opencode/files';
import { piFiles } from './pi/files';

/** Those that get copies of what is in Claude's folders. */
export const copyFiles: Record<Exclude<AgentId, 'claude'>, CopyFiles> = {
  copilot: copilotFiles,
  codex: codexFiles,
  antigravity: antigravityFiles,
  grok: grokFiles,
  opencode: opencodeFiles,
  pi: piFiles,
};

/** How each agent keeps its subagents and hooks. */
export const agentFiles: Record<AgentId, AgentFiles> = { claude: claudeFiles, ...copyFiles };
