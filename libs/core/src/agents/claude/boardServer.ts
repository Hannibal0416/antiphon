import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { boardTools } from '../../board/boardTools';
import type { BoardTools } from '../../board/workTracker';
import { toolsOf, type Sdk } from './ownServer';

const SERVER = 'board';
/** Allowed without asking: they only change the project's own board. */
export const BOARD_TOOLS = ['start_card', 'finish_card', 'task_card'].map((t) => `mcp__${SERVER}__${t}`);

/** Lets the lead of an agent team fill in the board, without editing its file. */
export const boardServer = (sdk: Sdk, t: BoardTools): McpSdkServerConfigWithInstance => sdk.createSdkMcpServer({ name: SERVER, tools: toolsOf(sdk, boardTools(t)) });
