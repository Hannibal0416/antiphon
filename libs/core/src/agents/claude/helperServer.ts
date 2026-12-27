import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { OTHERS_THAN_CLAUDE } from '@antiphon/shared/agents/common/abilities';
import type { AgentInfo } from '@antiphon/shared/library/api';
import type { HelperTools } from '../common/helpers';
import type { Sdk } from './ownServer';

/** Allowed without asking: what the other agent does is asked about like everything else. */
export const HELPER_TOOLS = ['start', 'wait'].map((t) => `mcp__team__${t}`);

const MAX_SHOWN = 40;
/** They are only in the folders of those agents, so Claude Code doesn't offer them. The tools may not be loaded yet, so this goes into the instructions. */
export function othersPrompt(agents: AgentInfo[]): string {
  const lines = agents
    .slice(0, MAX_SHOWN)
    .map(
      ({ ref, by, description }) =>
        `- ${ref} (with: ${[by!.agent, by!.model && `model: ${by!.model}`, by!.effort && `effort: ${by!.effort}`].filter(Boolean).join(', ')}): ${description.replace(/\s+/g, ' ').slice(0, 300)}`,
    );
  return lines.length
    ? `The user also has these agents, which work with another program and are not in the list of the Agent tool. When the user names one, or a task fits its description, start it with \`mcp__team__start\` (load that tool first if you have to), then call \`mcp__team__wait\` for its report. Do not use another agent in its place.\n${lines.join('\n')}`
    : '';
}

/** Lets Claude, as the lead of a team, give work to another coding agent. */
export function helperServer(sdk: Sdk, t: HelperTools): McpSdkServerConfigWithInstance {
  const answer = async (run: () => Promise<string>) => {
    try {
      return { content: [{ type: 'text' as const, text: await run() }] };
    } catch (err) {
      return { content: [{ type: 'text' as const, text: `That did not work: ${(err as Error).message}` }], isError: true };
    }
  };
  return sdk.createSdkMcpServer({
    name: 'team',
    tools: [
      sdk.tool(
        'start',
        'Only for agents that work with another program, such as Copilot: their step says so, or you are told when you try to start them. Starts one and returns at once; call `wait` for its report.',
        {
          with: z.enum(OTHERS_THAN_CLAUDE).describe('The program, as the step says'),
          model: z.string().optional().describe('Only if one is given for this agent, exactly as written'),
          effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().describe('Only if one is given for this agent'),
          agent: z.string().describe('The name of the agent, exactly as in the step. It gets the instructions of that agent by itself.'),
          description: z.string().describe('A few words, beginning with the number of the step, such as "Step 2: review the report"'),
          prompt: z.string().describe('A brief that stands on its own, as for your other agents'),
        },
        (p) => answer(() => t.start(p)),
      ),
      sdk.tool('wait', 'Waits until every agent started with `start` is done, and returns their reports. This can take many minutes.', {}, () => answer(() => t.wait())),
    ],
  });
}
