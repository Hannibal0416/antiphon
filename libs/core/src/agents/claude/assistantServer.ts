import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { askTool } from '../../assistants/askTool';
import type { AssistantTools } from '../../assistants/inChat';
import { toolsOf, type Sdk } from './ownServer';

/** Allowed without asking: an assistant can only read the project. */
export const ASSISTANT_TOOLS = ['mcp__assistants__ask'];

/** Lets Claude ask the user's assistants. Which ones there are is in a note, as that can change at any time. */
export function assistantServer(sdk: Sdk, t: AssistantTools): McpSdkServerConfigWithInstance {
  return sdk.createSdkMcpServer({ name: 'assistants', tools: toolsOf(sdk, [askTool(t)]) });
}
