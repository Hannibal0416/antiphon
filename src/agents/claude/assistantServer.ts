import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { AssistantTools } from '../../assistants/inChat';
import type { Sdk } from './boardTools';

/** Allowed without asking: an assistant can only read the project. */
export const ASSISTANT_TOOLS = ['mcp__assistants__ask'];

/** Lets Claude ask the user's assistants. Which ones there are is in a note, as that can change at any time. */
export function assistantServer(sdk: Sdk, t: AssistantTools): McpSdkServerConfigWithInstance {
  return sdk.createSdkMcpServer({
    name: 'assistants',
    tools: [
      sdk.tool(
        'ask',
        'Asks one of the user\'s assistants, which knows a part of this project and remembers earlier questions. Only for those you were told about. It can take a few minutes.',
        { assistant: z.string().describe('Its name'), question: z.string().describe('It does not see this conversation, so the question has to stand on its own') },
        async ({ assistant, question }) => {
          try {
            return { content: [{ type: 'text' as const, text: await t.ask(assistant, question) }] };
          } catch (err) {
            return { content: [{ type: 'text' as const, text: `That did not work: ${(err as Error).message}` }], isError: true };
          }
        },
      ),
    ],
  });
}
