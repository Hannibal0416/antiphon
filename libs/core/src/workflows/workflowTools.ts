import { z } from 'zod';
import { HELPER_AGENTS, OTHERS_THAN_CLAUDE, type AgentId } from '@antiphon/shared/agents/common/abilities';
import type { AgentTool } from '../agents/common/tools';
import { AroundSteps, MAKES } from './arrange';
import type { WorkflowTools } from './helper';

/** Lets an agent suggest a workflow, make one with the user, and switch to it. `lead` is that agent. */
export function workflowTools(t: WorkflowTools, lead: AgentId): AgentTool[] {
  const claude = lead === 'claude';
  const others = claude ? OTHERS_THAN_CLAUDE : (Object.keys(HELPER_AGENTS) as [AgentId, ...AgentId[]]);
  const agent = z.object({
    agent: z.string().describe('Its name, exactly as in the list'),
    task: z.string().describe('What it does in this step'),
    model: z
      .string()
      .optional()
      .describe(claude ? "One of Claude's; together with `with`, one of that program" : 'Only together with `with`: one of that program'),
    effort: z.string().optional(),
    with: z
      .enum(others)
      .optional()
      .describe(claude ? 'Works with this program instead of Claude; only if the user wants that' : 'Works with this program, whoever leads; only if the user wants that'),
    skills: z.array(z.string()).optional().describe('Skills that it uses in this workflow, besides its own, exactly as in the list'),
    mcp: z.array(z.string()).optional().describe('MCP servers that it gets'),
  });
  const command = z.object({
    command: z.string().describe('In the shell of the user, such as "npm test"'),
    if_it_fails: z.enum(['fix', 'ask', 'note']).optional().describe('fix: the agents of the step get its output, and it runs again. ask: the user decides. note: it goes on. fix if left out'),
    max_rounds: z.number().int().optional().describe('For fix: how often, 1 to 10'),
  });
  const step = z.object({
    title: z.string().describe('Two or three words'),
    approval: z.boolean().optional().describe('The user approves before it goes on; such a step has no agents'),
    instructions: z.string().optional().describe('For the lead: what to pay attention to in this step'),
    agents: z.array(agent).optional().describe('They work at the same time'),
    back_to: z.number().int().optional().describe('Number of the earlier step to go back to while there are problems; the first step is 1'),
    max_rounds: z.number().int().optional().describe('How often, 1 to 10'),
    makes: z.string().optional().describe(MAKES),
    run_after: z.array(command).optional().describe('Commands that Antiphon runs by itself each time the agents of this step are done, such as the tests. The user has to allow each one'),
  });
  const personal = z.boolean().optional().describe('For all projects of the user, instead of only this one');
  const howTo = z.object({ what: z.enum(['agent', 'skill', 'hook']), personal });
  const idea = z.object({
    name: z.string().describe('Lower case letters, digits and dashes'),
    description: z.string().describe('What kind of work it is for, in one sentence'),
    lead: z.string().optional().describe('What the team lead should pay attention to'),
    steps: z.array(step).min(1),
    blocks: z.array(AroundSteps).optional().describe('Conditions and loops around some of the steps. Without them, the steps are done one after the other'),
    personal,
  });
  const wanted = z.object({ name: z.string(), request: z.string().optional().describe('What the user asked for, in a sentence or two') });

  const work = z.object({
    name: z.string(),
    request: z
      .string()
      .describe('The work, with all that the user said about it and nothing of your own. Leave out which workflow and that it is in the background. The other agent does not see this conversation'),
  });

  const list: AgentTool = { name: 'list', description: "The user's workflows and agents, and how to make a new workflow.", input: z.object({}), run: async () => t.list() };
  const howToCreate: AgentTool<typeof howTo> = {
    name: 'how_to_create',
    description: 'How to make an agent, a skill or a hook with the user, and where to save it. Call it before you make one for a workflow.',
    input: howTo,
    run: async (p) => t.howToCreate(p.what, !!p.personal),
  };
  const save: AgentTool<typeof idea> = { name: 'save', description: 'Saves a new workflow, once the user agreed to it. Its agents must exist already.', input: idea, run: async (p) => t.save(p) };
  const use: AgentTool<typeof wanted> = {
    name: 'use',
    description: 'Switches the conversation to a workflow, once the user agreed. An empty name goes back to a regular chat. If the user has Auto on, it counts only for this request.',
    input: wanted,
    run: async ({ name, request }) => [t.use(name, request), await t.settled?.()].filter(Boolean).join('\n\n'),
  };
  const { start } = t;
  if (!start) return [list, howToCreate, save, use];
  const apart: AgentTool<typeof work> = {
    name: 'start',
    description:
      'Starts a workflow in the background, led by another agent, only if the user wants that. They are asked first, so do not ask yourself. Returns once it has started, not when it is done.',
    input: work,
    run: async ({ name, request }) => start(name, request),
  };
  return [list, howToCreate, save, use, apart];
}
