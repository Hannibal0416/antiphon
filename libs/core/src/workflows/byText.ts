import { z } from 'zod';
import type { Maker } from '../library/chat';
import { listAgents, saveAgent, type Places } from '../library/store';
import { HELPER_AGENTS, type AgentId } from '@antiphon/shared/agents/common/abilities';
import { EFFORTS, findErrors, missingAgents } from '@antiphon/shared/workflows/edit';
import { ABOUT_BLOCKS, AroundSteps } from './arrange';
import { workflowOf, type WorkflowHelper } from './helper';

const BLOCK = /```antiphon-workflow\s*\n([\s\S]*?)\n\s*```/;
const Idea = z.object({
  name: z.string(),
  description: z.string(),
  lead: z.string().optional(),
  new_agents: z
    .array(z.object({ name: z.string(), description: z.string(), instructions: z.string(), read_only: z.boolean().optional() }))
    .max(10)
    .optional(),
  steps: z
    .array(
      z.object({
        title: z.string(),
        approval: z.boolean().optional(),
        instructions: z.string().optional(),
        agents: z
          .array(
            z
              .object({
                agent: z.string(),
                task: z.string(),
                with: z.string().optional(),
                model: z.string().optional(),
                effort: z.enum(EFFORTS as [string, ...string[]]).optional(),
              })
              .refine((m) => m.with || !(m.model || m.effort), 'model and effort need `with`: the agent they belong to'),
          )
          .optional(),
        back_to: z.number().int().optional(),
        max_rounds: z.number().int().optional(),
        makes: z.string().optional(),
      }),
    )
    .min(1),
  blocks: z.array(AroundSteps).optional(),
});

const EXAMPLE = {
  name: 'lower-case-name',
  description: 'What kind of work it is for, in one sentence',
  lead: 'What the team lead should pay attention to; can be left out',
  new_agents: [{ name: 'fact-checker', description: 'When to give it work', instructions: 'What it does and what it reports back. It sees nothing of the conversation.', read_only: true }],
  steps: [
    { title: 'Write', agents: [{ agent: 'general-purpose', task: 'What it does in this step' }] },
    { title: 'You approve', approval: true },
    { title: 'Check', agents: [{ agent: 'fact-checker', task: 'What it does in this step' }], back_to: 1, max_rounds: 3 },
  ],
};

const BLOCK_EXAMPLES: AroundSteps[] = [
  { kind: 'if', condition: 'the bug can be reproduced', first: 2, last: 4, else_from: 4 },
  { kind: 'repeat_until', condition: 'all tests pass', first: 2, last: 3, max: 5 },
  { kind: 'for_each', item: 'task', list: 'tasks', first: 3, last: 4, max: 20 },
];

/** Making a workflow in the chat with an agent that can't be given tools: it writes the workflow as a block of text, which is saved here. */
export class WorkflowByText {
  private waiting: { personal: boolean; made: Set<string> } | undefined;

  constructor(private readonly host: { places(): Places; helper: Pick<WorkflowHelper, 'known' | 'save'>; signedIn(): AgentId[] }) {}

  begin(idea: string, personal: boolean, maker: Maker): { text: string; note: string } {
    this.waiting = { personal, made: new Set() };
    const what = idea.trim();
    const rules = [
      'The user pressed a button to create a workflow (a team of agents with steps) with you in this conversation. Do this yourself: start no agents, and write no files.',
      this.host.helper.known(),
      [
        'A workflow is for a kind of work, not for one request, so leave the details of this request out of it.',
        "Keep it small: usually two to five steps. Agents that do not need each other's results go in one step and work at the same time. Let another agent check the result, and go back to the step that can fix the problems (`back_to`, counted from 1). Add an approval where a wrong turn would be costly; such a step has no agents.",
        `${ABOUT_BLOCKS} Such a block is one of ${BLOCK_EXAMPLES.map((b) => `\`${JSON.stringify(b)}\``).join(', ')}, in a list \`blocks\` next to \`steps\`.`,
        'Use agents from the list where they fit; `general-purpose` with a clear task is often enough. Describe a new one under `new_agents` only for a role that needs instructions of its own.',
        ...this.choice(),
        `Ask what you need to know with ${maker.ask}, a few short questions at a time, and skip what is already clear.`,
        'Show the user the steps, who does what, and what would be new, and get their OK. Only then write the workflow, once, as a code block exactly like this. It is saved as soon as you write it, so do not write such a block before that, not even as a draft:',
      ]
        .map((l) => `- ${l}`)
        .join('\n'),
      `\`\`\`antiphon-workflow\n${JSON.stringify(EXAMPLE, null, 1)}\n\`\`\``,
    ];
    return { text: what ? `Help me create a workflow: ${what}` : 'Help me create a workflow.', note: `<create_request>${rules.join('\n\n').replaceAll('</create_request>', '')}</create_request>` };
  }

  /** Who can do a step in place of the lead. Nothing to say if there is only one. */
  private choice(): string[] {
    const ids = this.host.signedIn();
    if (ids.length < 2) return [];
    return [
      `The agents of a step work with whoever leads. Only if the user wants another program to do one's work, for example to let it check what the first one made, add \`with\` to that agent in its step: ${ids.map((id) => `"${id}" (${HELPER_AGENTS[id]})`).join(', ')}. The user is signed in to these and no others. Add \`model\` and \`effort\` (${EFFORTS.join(', ')}) next to \`with\` only if the user named them.`,
    ];
  }

  /** The conversation is another one now. */
  forget(): void {
    this.waiting = undefined;
  }

  /** Looks for the workflow in a reply. Undefined if there is none; throws if it can't be saved. */
  reply(text: string): string | undefined {
    const json = this.waiting && BLOCK.exec(text)?.[1];
    if (!this.waiting || !json) return undefined;
    const { personal, made } = this.waiting;
    const found = Idea.safeParse(parsed(json));
    if (!found.success) throw new Error(found.error.issues.map((i) => `${i.path.join('.') || 'the block'}: ${i.message}`).join('; '));
    const { new_agents: agents = [], ...idea } = found.data;
    const ids = this.host.signedIn();
    const other = idea.steps.flatMap((s) => s.agents ?? []).find((m) => m.with && !ids.includes(m.with as AgentId));
    if (other) throw new Error(`${other.agent} can't work with "${other.with}": the user is signed in to ${ids.join(', ') || 'no agent'}`);
    const places = this.host.places();
    // Everything that can be wrong is found before the first file is written.
    const w = workflowOf(idea);
    const [error] = findErrors(w);
    if (error) throw new Error(error);
    const missing = missingAgents(w, [...listAgents(places).map((a) => a.ref), ...agents.map((a) => a.name)]);
    if (missing.length) throw new Error(`there is no agent named ${missing.join(', ')}`);
    for (const a of agents) {
      if (made.has(a.name)) continue; // from a try before this one
      const settings = {
        name: a.name,
        description: a.description,
        prompt: a.instructions,
        model: '',
        effort: '' as const,
        skills: [],
        color: '',
        extra: '',
        tools: a.read_only ? ['Read', 'Grep', 'Glob'] : undefined,
      };
      saveAgent(places, { source: personal ? 'user' : 'project', settings });
      made.add(a.name);
    }
    this.host.helper.save({ ...idea, personal });
    this.waiting = undefined;
    return w.name;
  }
}

function parsed(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch (err) {
    throw new Error(`the block is not valid JSON (${(err as Error).message})`);
  }
}
