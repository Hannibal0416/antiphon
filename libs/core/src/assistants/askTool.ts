import { z } from 'zod';
import type { AgentTool } from '../agents/common/tools';
import type { AssistantTools } from './inChat';

const input = z.object({
  assistant: z.string().describe('Its name'),
  question: z.string().describe('It does not see this conversation, so the question has to stand on its own'),
});

/** Asks an assistant of the user. The same for every agent that can be given tools. */
export const askTool = (t: AssistantTools): AgentTool<typeof input> => ({
  name: 'ask',
  description: "Asks one of the user's assistants, which knows a part of this project and remembers earlier questions. Only for those you were told about. It can take a few minutes.",
  input,
  run: ({ assistant, question }) => t.ask(assistant, question),
});
