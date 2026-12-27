import type { z } from 'zod';
import { errMessage } from '../../util';

/** A tool of this extension that an agent can use. `run` gives the answer for the agent, and throws a problem. */
export interface AgentTool<T extends z.ZodObject = z.ZodObject> {
  name: string;
  description: string;
  input: T;
  run(input: z.infer<T>): Promise<string>;
  /** For one whose answer an agent normally doesn't have to stop for: whether it has to read this one. */
  needsReading?(answer: string): boolean;
}

/** In the form of MCP. */
export async function runTool<T extends z.ZodObject>(tool: AgentTool<T>, input: z.infer<T>): Promise<{ content: { type: 'text'; text: string }[]; isError?: true }> {
  try {
    return { content: [{ type: 'text', text: await tool.run(input) }] };
  } catch (err) {
    return { content: [{ type: 'text', text: `That did not work: ${errMessage(err)}` }], isError: true };
  }
}
