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
        'Only for the lead of an agent team. Marks the card of the request as done, and makes the report that the user sees for this run. Call it when all of the work is finished. Say only what really happened: a check that nobody ran is skipped, not passed.',
        {
          summary: z.string().describe('Markdown, a few sentences: what was done and what is still open. Name the files that matter, in backticks. Leave out what the other fields say.'),
          checks: z
            .array(
              z.object({
                name: z.string().describe('Such as "npm test" or "Code review"'),
                result: z.enum(['passed', 'failed', 'skipped']),
                detail: z.string().optional().describe('One line, such as "252 tests" or why it was skipped'),
              }),
            )
            .max(20)
            .optional()
            .describe('How the work was checked: commands that ran, reviews and tests'),
          look_first: z
            .array(
              z.object({
                title: z.string(),
                why: z.string().describe('What was decided or left as it is, and what happens if that is wrong'),
                where: z.string().optional().describe('The file, with the line if there is one, such as "src/main.ts:42"'),
                severity: z.enum(['high', 'medium', 'low']),
              }),
            )
            .max(10)
            .optional()
            .describe('What the user should look at before they rely on the work: guesses, open problems, risky places. Leave it out if there is nothing.'),
          next_steps: z.array(z.string()).max(10).optional().describe('What the user may want to do now'),
        },
        async ({ summary, checks, look_first: look, next_steps: next }) => say(t.finishCard(summary, { checks, look, next })),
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
