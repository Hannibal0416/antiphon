import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import type { AgentTool } from '../common/tools';
import { toolsOf, type Sdk } from './ownServer';

/** Allowed without asking, because each asks the user itself, once for a website. */
export const browserToolNames = (tools: AgentTool[]): string[] => tools.map((t) => `mcp__browser__${t.name}`);

/** Lets Claude use a browser. */
export function browserServer(sdk: Sdk, tools: AgentTool[]): McpSdkServerConfigWithInstance {
  return sdk.createSdkMcpServer({ name: 'browser', tools: toolsOf(sdk, tools) });
}
