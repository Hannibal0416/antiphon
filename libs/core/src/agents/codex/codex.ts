import * as os from 'node:os';
import * as path from 'node:path';
import { AcpSession, type Profile } from '../acp/acpSession';
import { acpConversations, NO_PLACE, sessionFork } from '../acp/saved';
import { signedIn } from '../acp/signedIn';
import { voiceNote } from '../acp/voiceNote';
import type { Account } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent } from '../common/agent';
import { toolEnv, type VoiceConfig } from '../../config';
import { runProgram } from '../../runProgram';
import { CODEX_LEADS } from './leading';
import { codexLimits } from './limits';
import { codexSubagents } from './subagents';

/**
 * Commands can read, and must ask to do more; so must edits. Codex's own
 * "workspace-write" would edit without asking, so edits are accepted by us.
 */
const careful = { mode: 'read-only', collaboration_mode: 'default' };

const HOW = 'Click Codex in the upper left of the chat and choose Accounts';

function profile(config: VoiceConfig): Profile {
  const env = toolEnv();
  // Until the panel's mode is set, and whatever is set for other editors.
  env.INITIAL_AGENT_MODE = 'read-only';
  delete env.CODEX_ACP_EXTERNAL_SANDBOX;
  const p: Profile = {
    id: 'codex',
    name: 'Codex',
    command: { file: config.codexPath || 'codex-acp', args: [], env },
    // With the second one it says where a conversation can be copied.
    capabilities: { subagents: {}, session: { cursors: {} } },
    install: HOW,
    signIn: HOW,
    modes: {
      ask: careful,
      acceptEdits: careful,
      plan: { mode: 'read-only', collaboration_mode: 'plan' },
      auto: { mode: 'agent', collaboration_mode: 'default' },
      readOnly: careful,
    },
    // A goal goes on after its turn, which can't be followed here.
    hidden: ['plan', 'goal', 'logout', 'rename', 'model', 'permissions', 'approvals', 'fast'],
    instructions: voiceNote('request_user_input_async'),
    noise: /^$/,
    repeats: /^call_/,
    home: env.CODEX_HOME || path.join(os.homedir(), '.codex'),
    subagents: codexSubagents,
    mcpTool: ({ rawInput, _meta }) => (_meta?.is_mcp_tool_call && typeof rawInput === 'object' ? { server: rawInput.server, tool: rawInput.tool, input: rawInput.arguments } : undefined),
    oneProgram: true,
    // It says null for a file that wasn't there.
    madeNew: () => false,
    copy: (request, id, cwd, end) => {
      if (end && !end.cursor) throw new Error(NO_PLACE);
      return sessionFork(request, id, cwd, end && { cursorId: end.cursor });
    },
  };
  p.limits = () => codexLimits(p, os.tmpdir());
  return p;
}

async function account(config: VoiceConfig): Promise<Account> {
  const p = profile(config);
  const { file, env } = p.command;
  const v = await runProgram({ file, args: ['--version'], env });
  if (!v) return { state: 'missing', problem: config.codexPath && `There is no program at ${config.codexPath}. Change or clear the setting antiphon.codexPath.` };
  const version = `Codex adapter ${/\d+(?:\.\d+)+/.exec(v.output)?.[0] ?? ''}`.trim();
  const { yes, who } = await signedIn(p);
  return yes ? { state: 'ready', version, who } : { state: 'signedOut', version };
}

/** OpenAI Codex, through its adapter for the Agent Client Protocol. */
export const codex: CodingAgent = {
  id: 'codex',
  name: 'Codex',
  can: { pictures: true, teams: true, tools: true, rewind: true, fork: true, background: true, stopTasks: true, claudePanel: false, compactAt: false },
  leads: CODEX_LEADS,
  session: (options, config) => new AcpSession(options, profile(config)),
  saved: (config) => acpConversations(profile(config)),
  account,
  limits: async (config) => profile(config).limits?.(),
  setup: (config) => ({
    install: { line: 'brew install codex-acp', url: 'https://github.com/agentclientprotocol/codex-acp#readme' },
    signIn: [{ label: 'Sign in with ChatGPT', about: 'Needs a ChatGPT plan with Codex. An API key in OPENAI_API_KEY works too.', program: { ...profile(config).command, args: ['login'] } }],
    shared: 'The codex program and the Codex extension use the same sign-in.',
  }),
};
