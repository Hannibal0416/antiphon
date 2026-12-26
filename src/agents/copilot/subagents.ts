import type { SubagentRules } from '../acp/subagents';

const ID = /agent_id: ([\w-]+)/;

/**
 * Copilot's `task` tool, as version 1.0.129 reports it. Calls and messages of
 * a subagent carry its ID. When one in the background is done, Copilot reads
 * its answer with `read_agent`.
 */
export const copilotSubagents: SubagentRules = {
  from: (u) => u._meta?.['github.com/copilot']?.agentId,
  task({ rawInput }) {
    if (typeof rawInput !== 'object') return undefined;
    const { agent_type: type, prompt } = rawInput;
    return typeof type === 'string' && typeof prompt === 'string' ? { type, prompt } : undefined;
  },
  relay: {
    // It gets the message while it works. Small models sometimes go on as if there were none.
    steps: ({ agent }) => [
      `Call \`write_agent\` with agent_id ${agent} and the text between the message tags, word for word. Do this first, also if the subagent seems to be nearly done.`,
      'When you read its report later: if that does not say that the user wrote to it, it has missed the message. Then send the same text once more with `write_agent`, and read its new answer with `read_agent` and `wait`. That new answer is its report from then on: use it, and not the first one. Do that at most once.',
    ],
    sent: ({ rawInput: r }) => (typeof r === 'object' && typeof r.agent_id === 'string' && 'message' in r ? { id: r.agent_id } : undefined),
  },
  background: (result) => (result.startsWith('Agent started in background') ? { id: ID.exec(result)?.[1] } : undefined),
  ended({ rawInput }, result) {
    if (typeof rawInput !== 'object' || typeof rawInput.agent_id !== 'string') return undefined;
    const status = /, status: (\w+)/.exec(result.split('\n')[0])?.[1];
    if (!status || status === 'running' || /\n\s*No turns starting at/.test(result)) return undefined;
    // From the second turn on, what it was asked stands before its answer.
    const report = result
      .split(/\n\[Turn \d+\]\n/)
      .pop()!
      .replace(/^\[Message\]\n[^]*?\n\[Response\]\n/, '');
    return { id: rawInput.agent_id, failed: status === 'failed', report };
  },
};
