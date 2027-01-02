import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import type { AgentTool } from '../common/tools';
import { toolsOf, type Sdk } from './ownServer';

/** Allowed without asking: the user sees each change and can undo it. */
export const MEMORY_TOOLS = ['mcp__memory__save'];

/** Lets Claude note something that all agents know from then on. */
export const memoryServer = (sdk: Sdk, save: AgentTool): McpSdkServerConfigWithInstance => sdk.createSdkMcpServer({ name: 'memory', tools: toolsOf(sdk, [save]) });
