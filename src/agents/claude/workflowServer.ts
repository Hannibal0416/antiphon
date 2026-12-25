import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { OTHERS_THAN_CLAUDE } from '../common/abilities';
import type { WorkflowTools } from '../../workflows/helper';
import type { Sdk } from './boardTools';

/** Allowed without asking. Not `save`: the user sees what is saved, and says yes. */
export const WORKFLOW_TOOLS = ['list', 'how_to_create', 'use'].map((t) => `mcp__workflows__${t}`);

/** Lets Claude suggest a workflow, make one with the user, and switch to it. */
export function workflowServer(sdk: Sdk, t: WorkflowTools): McpSdkServerConfigWithInstance {
  const answer = async (run: () => string) => {
    try {
      return { content: [{ type: 'text' as const, text: run() }] };
    } catch (err) {
      return { content: [{ type: 'text' as const, text: `That did not work: ${(err as Error).message}` }], isError: true };
    }
  };
  const agent = z.object({
    agent: z.string().describe('Its name, exactly as in the list'),
    task: z.string().describe('What it does in this step'),
    model: z.string().optional().describe('One of Claude\'s; together with `with`, one of that program'),
    effort: z.string().optional(),
    with: z.enum(OTHERS_THAN_CLAUDE).optional().describe('Works with this program instead of Claude; only if the user wants that'),
  });
  const step = z.object({
    title: z.string().describe('Two or three words'),
    approval: z.boolean().optional().describe('The user approves before it goes on; such a step has no agents'),
    instructions: z.string().optional().describe('For the lead: what to pay attention to in this step'),
    agents: z.array(agent).optional().describe('They work at the same time'),
    back_to: z.number().int().optional().describe('Number of the earlier step to go back to while there are problems; the first step is 1'),
    max_rounds: z.number().int().optional().describe('How often, 1 to 10'),
  });
  return sdk.createSdkMcpServer({
    name: 'workflows',
    tools: [
      sdk.tool('list', "The user's workflows and agents, and how to make a new workflow.", {}, () => answer(() => t.list())),
      sdk.tool(
        'how_to_create',
        'How to make an agent, a skill or a hook with the user, and where to save it. Call it before you make one for a workflow.',
        { what: z.enum(['agent', 'skill', 'hook']), personal: z.boolean().optional().describe('For all projects of the user, instead of only this one') },
        ({ what, personal }) => answer(() => t.howToCreate(what, !!personal)),
      ),
      sdk.tool(
        'save',
        'Saves a new workflow, once the user agreed to it. Its agents must exist already.',
        {
          name: z.string().describe('Lower case letters, digits and dashes'),
          description: z.string().describe('What kind of work it is for, in one sentence'),
          lead: z.string().optional().describe('What the team lead should pay attention to'),
          steps: z.array(step).min(1),
          personal: z.boolean().optional().describe('For all projects of the user, instead of only this one'),
        },
        (idea) => answer(() => t.save(idea)),
      ),
      sdk.tool(
        'use',
        'Switches the conversation to a workflow, once the user agreed. An empty name goes back to a regular chat. If the user has Auto on, it counts only for this request.',
        { name: z.string(), request: z.string().optional().describe('What the user asked for, in a sentence or two') },
        ({ name, request }) => answer(() => t.use(name, request)),
      ),
    ],
  });
}
