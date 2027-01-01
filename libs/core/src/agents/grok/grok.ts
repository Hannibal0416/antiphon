import * as os from 'node:os';
import * as path from 'node:path';
import { AcpSession, type OwnMode, type Profile } from '../acp/acpSession';
import { acpConversations, NO_PLACE } from '../acp/saved';
import { signedIn } from '../acp/signedIn';
import { voiceNote } from '../acp/voiceNote';
import type { Account } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent, SessionOptions } from '../common/agent';
import { toolEnv, type VoiceConfig } from '../../config';
import { shipped } from '../../host';
import { runProgram } from '../../runProgram';
import { grokAnswer, grokAsked, grokNews } from './extensions';
import { GROK_LEADS } from './leading';
import { grokLimits } from './limits';
import { grokShells } from './shells';
import { grokSubagents } from './subagents';

const HOW = 'Click Grok in the upper left of the chat and choose Accounts';

/** The user's own settings may allow everything, whatever the panel says. An update in the middle of a chat helps nobody. */
const ALWAYS = ['--no-auto-update', '--permission-mode', 'default'];
/** A helper does its task itself. */
const HELPER = ['--no-subagents'];
const deny = (...tools: string[]) => tools.flatMap((t) => ['--deny', t]);
/** Memory would bring in what was said elsewhere. */
const ONLY_FILES = [...HELPER, '--disable-web-search', '--no-memory', ...deny('Bash', 'Edit', 'Write', 'WebFetch', 'WebSearch', 'MCPTool')];
/** It can't be started without tools, so it is refused all of them. */
const NO_TOOLS = [...ONLY_FILES, ...deny('Read', 'Grep')];

/**
 * Grok takes over what Claude Code's settings and its own allow, also "acceptEdits" and "bypassPermissions", and no option
 * turns that off. Then it would not ask, whatever the panel says. So it gets a plugin, for this conversation only, whose
 * hook tells it to ask before everything but looking. The user's own settings are never changed.
 */
const asks = () => shipped('helpers', 'grok');
/** Auto mode has to be turned off in so many words: when it is only left out, Grok goes on editing without asking. */
const careful = (): OwnMode => ({ id: 'default', opening: { autoMode: false, yoloMode: false, pluginDirs: [asks()] }, asksFirst: true });

function profile(config: VoiceConfig, { helper, noTools, onlyFiles }: Pick<SessionOptions, 'helper' | 'noTools' | 'onlyFiles'> = {}): Profile {
  const env = toolEnv();
  const home = env.GROK_HOME || path.join(os.homedir(), '.grok');
  // Where xAI's own installer puts it.
  env.ANTIPHON_NODE = process.execPath; // runs the hook
  env.PATH = `${env.PATH}:${path.join(home, 'bin')}:${path.join(os.homedir(), '.local', 'bin')}`;
  const p: Profile = {
    id: 'grok',
    name: 'Grok',
    // Another Grok that is open must not share its process with this one, which has other permissions.
    command: { file: config.grokPath || 'grok', args: [...ALWAYS, ...(noTools ? NO_TOOLS : onlyFiles ? ONLY_FILES : helper ? HELPER : []), 'agent', '--no-leader', 'stdio'], env },
    install: HOW,
    signIn: HOW,
    ownModes: {
      ask: careful(),
      acceptEdits: careful(), // accepted by us
      plan: { ...careful(), id: 'plan' },
      auto: { id: 'default', opening: { autoMode: true, yoloMode: false } },
      readOnly: careful(),
    },
    // Goals, loops and workflows go on after their turn, which can't be followed here.
    hidden: ['always-approve', 'auto', 'auto-review', 'plan', 'model', 'permissions', 'goal', 'loop', 'workflow', 'deep-research', 'feedback', 'login', 'logout'],
    instructions: voiceNote('ask_user_question'),
    noise: /^$/,
    // It doesn't offer this for what a hook makes it ask.
    noAlways: true,
    asked: grokAsked,
    keeps: (file) => file.startsWith(path.join(home, 'sessions') + path.sep) && path.basename(file) === 'plan.md',
    ownTitles: true,
    mcpTool: ({ rawInput }) => {
      if (typeof rawInput !== 'object' || typeof rawInput.tool_name !== 'string') return undefined;
      const [server, ...tool] = rawInput.tool_name.split('__');
      return { server, tool: tool.join('__'), input: rawInput.tool_input };
    },
    home,
    subagents: grokSubagents,
    copy: async (request, id, cwd, end) => {
      if (end && !end.promptIndex) throw new Error(NO_PLACE);
      // It names the last message that is kept.
      const targetPromptIndex = end && end.promptIndex! - 1;
      const { newSessionId } = await request<{ newSessionId: string }>('_x.ai/session/fork', { sourceSessionId: id, sourceCwd: cwd, newCwd: cwd, targetPromptIndex });
      return newSessionId;
    },
    unlabelled: true,
    detailsLater: (t) => !t.kind,
    madeNew: ({ rawOutput }) => /has been created\.?$/.test(rawOutput?.EditsApplied?.tool_output_for_prompt ?? ''),
    startsItself: true,
    news: grokNews,
    answer: grokAnswer,
    shells: grokShells,
    steer: (sessionId, text) => ({ method: '_x.ai/interject', params: { sessionId, text } }),
    stopSubagent: (sessionId, subagentId) => ({ method: '_x.ai/subagent/cancel', params: { sessionId, subagentId } }),
  };
  // A key is paid by use.
  p.limits = async () => (env.XAI_API_KEY ? undefined : grokLimits(p, os.tmpdir()));
  return p;
}

async function account(config: VoiceConfig): Promise<Account> {
  const p = profile(config);
  const { file, env } = p.command;
  const v = await runProgram({ file, args: ['--version'], env });
  if (!v) return { state: 'missing', problem: config.grokPath && `There is no program at ${config.grokPath}. Change or clear the setting antiphon.grokPath.` };
  const version = `Grok Build ${/\d+(?:\.\d+)+/.exec(v.output)?.[0] ?? ''}`.trim();
  if (!(await signedIn(p)).yes) return { state: 'signedOut', version };
  // It takes any key for a sign-in, and only finds out that it is wrong when it is used.
  return env.XAI_API_KEY ? { state: 'ready', version, who: 'There is a key in XAI_API_KEY. Press Test to see if it works' } : { state: 'ready', version };
}

/** xAI's Grok Build, through the Agent Client Protocol. It signs in by itself: its stored sign-in is never read here. */
export const grok: CodingAgent = {
  id: 'grok',
  name: 'Grok',
  can: { pictures: true, teams: true, tools: true, rewind: true, fork: true, background: true, stopTasks: true, claudePanel: false, compactAt: false },
  leads: GROK_LEADS,
  session: (options, config) => new AcpSession(options, profile(config, options)),
  saved: (config) => acpConversations(profile(config)),
  account,
  limits: async (config) => profile(config).limits?.(),
  setup: (config) => ({
    install: { line: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash', url: 'https://docs.grok.com/build/overview' },
    signIn: [{ label: 'Sign in with xAI', about: 'Needs an xAI account with Grok Build. An API key in XAI_API_KEY works too.', program: { ...profile(config).command, args: ['login'] } }],
    shared: 'The grok program in the terminal uses the same sign-in.',
  }),
};
