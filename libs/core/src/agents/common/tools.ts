import type { z } from 'zod';
import { errMessage } from '../../util';

/** A tool of this extension that an agent can use. `run` gives the answer for the agent, and throws a problem. `caller` is the same for all calls of one conversation. */
export interface AgentTool<T extends z.ZodObject = z.ZodObject> {
  name: string;
  description: string;
  input: T;
  run(input: z.infer<T>, caller?: object): Promise<string>;
  /** The same for one that can also answer with a picture. Used in the place of `run` where an agent can get one. */
  withPicture?(input: z.infer<T>, caller?: object): Promise<ToolReply>;
  /** For one whose answer an agent normally doesn't have to stop for: whether it has to read this one. */
  needsReading?(answer: string): boolean;
}

export interface ToolReply {
  text: string;
  /** A JPEG, as base64. */
  picture?: string;
}

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** In the form of MCP. */
export async function runTool<T extends z.ZodObject>(tool: AgentTool<T>, input: z.infer<T>, caller?: object): Promise<{ content: Content[]; isError?: true }> {
  try {
    const { text, picture }: ToolReply = tool.withPicture ? await tool.withPicture(input, caller) : { text: await tool.run(input, caller) };
    return { content: [{ type: 'text', text }, ...(picture ? [{ type: 'image' as const, data: picture, mimeType: 'image/jpeg' }] : [])] };
  } catch (err) {
    return { content: [{ type: 'text', text: `That did not work: ${errMessage(err)}` }], isError: true };
  }
}
