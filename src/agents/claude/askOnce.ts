import * as os from 'node:os';
import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { VoiceConfig } from '../../config';
import type { Ask } from '../../inbox/triage';
import { checkAccount, signedInEnv } from './apiKey';
import { installedClaude } from './program';
import { loadSdk } from './sdk';

/**
 * One question with an answer in a fixed form. Made for text from strangers: the model has no tools, no
 * files and no memory, so whatever the text says, all that comes back is the answer.
 */
export async function askOnce({ system, prompt, schema }: Ask, config: VoiceConfig, model = 'haiku', wait = 90_000): Promise<unknown> {
  const sdk = await loadSdk();
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), wait);
  const options: Options = {
    abortController,
    pathToClaudeCodeExecutable: installedClaude(config.claudePath),
    cwd: os.tmpdir(),
    model,
    systemPrompt: system,
    outputFormat: { type: 'json_schema', schema },
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    // They can say how to sign in. Their hooks are for real work.
    settingSources: ['user'],
    settings: { disableAllHooks: true },
    settingsDelivery: 'argv', // older versions of Claude Code can read only this, and it is no secret
    persistSession: false,
    canUseTool: async () => ({ behavior: 'deny', message: 'There are no tools here.' }),
    env: { ...((await signedInEnv(config.configDir)) ?? process.env), ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
  };
  let mayAsk = () => {};
  const allowed = new Promise<void>((resolve) => (mayAsk = resolve));
  const question = async function* (): AsyncGenerator<SDKUserMessage> {
    await allowed;
    yield { type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null };
  };
  let refused: Error | undefined;
  try {
    const claude = sdk.query({ prompt: question(), options });
    checkAccount(claude).then(mayAsk, (err: Error) => {
      refused = err;
      abortController.abort();
    });
    for await (const m of claude) {
      if (m.type !== 'result') continue;
      if (m.subtype !== 'success') throw new Error(m.errors?.join(' ') || 'Claude gave no answer');
      if (m.is_error || m.structured_output === undefined) throw new Error(m.result || 'Claude gave no answer');
      return m.structured_output;
    }
    throw new Error('Claude stopped before it answered');
  } catch (err) {
    if (refused) throw refused;
    if (abortController.signal.aborted) throw new Error(`Claude didn't answer within ${wait / 1000} seconds`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
