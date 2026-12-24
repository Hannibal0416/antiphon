import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import type { AgentSdk } from './sdk';
import { z } from 'zod';
import type { BoardTools } from '../../board/workTracker';

const SERVER = 'board';
/** Allowed without asking: they only change the project's own board. */
export const BOARD_TOOLS = ['start_card', 'finish_card', 'task_card'].map((t) => `mcp__${SERVER}__${t}`);

export type Sdk = Pick<AgentSdk, 'createSdkMcpServer' | 'tool'>;

/** Lets the lead of an agent team fill in the board, without editing its file. */
export function boardServer(sdk: Sdk, t: BoardTools): McpSdkServerConfigWithInstance {
  const say = (text: string) => ({ content: [{ type: 'text' as const, text }] });
  return sdk.createSdkMcpServer({
    name: SERVER,
    tools: [
      sdk.tool(
        'start_card',
        "Only for the lead of an agent team. Puts the user's request on the project's board, with your plan, before the first agent starts. Call it once for each new request, not when you go on with one.",
        {
          title: z.string().min(1).describe('What the user asked for, in a few words, such as "Report on electric bikes"'),
          plan: z.string().describe('Your plan, in short Markdown: the goal, what each step will do, and how the result is checked'),
        },
        async ({ title, plan }) => say(t.startCard(title, plan)),
      ),
      sdk.tool(
        'finish_card',
        'Only for the lead of an agent team. Marks the card of the request as done. Call it when all of the work is finished.',
        { summary: z.string().describe('Markdown, a few sentences: what was done, how it was checked, what is still open. Name the files that matter, in backticks.') },
        async ({ summary }) => say(t.finishCard(summary)),
      ),
      sdk.tool(
        'task_card',
        'Only for the lead of an agent team, and only for big work with parts that are worth following by themselves. Adds a card for one part, or moves it.',
        {
          id: z.string().optional().describe('The card to move, as given when it was added. Leave it out to add one.'),
          title: z.string().optional().describe('Needed for a new card'),
          stage: z.enum(['todo', 'progress', 'review', 'done']),
        },
        async (card) => say(t.taskCard(card)),
      ),
    ],
  });
}
