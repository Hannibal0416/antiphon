import { START_FENCE } from '@antiphon/shared/agents/common/abilities';
import type { LeadWords } from '@antiphon/shared/workflows/brief';

interface Known {
  name: string;
  description: string;
  steps: string[];
}

const line = ({ name, description, steps }: Known) => `- \`${name}\`: ${description.replace(/\s+/g, ' ').trim() || 'no description'}${steps.length ? ` (${steps.join(' → ')})` : ''}`;

/**
 * What the agent is told while the user has Auto on: it finds the workflow for each request and asks before it uses it.
 * It gets the instructions of a workflow only then, so the others don't take up its attention. `ready` are the ready-made ones the user hasn't added.
 * `outside`: it isn't Auto but a regular chat that the user writes to from a chat app.
 */
export function autoBrief(workflows: Known[], ready: Known[], words: LeadWords, outside = false): string {
  const example = JSON.stringify({ workflow: workflows[0].name, request: '<what the user asked for>' });
  const use = words.claudeTools
    ? 'To use one, call `mcp__workflows__use` with its name and the request (load that tool first if you have to). The answer has its instructions.'
    : `To use one, write this block into your reply, with the name of the workflow, and end your turn. The user does not see it. You then get its instructions as the next message:\n\n${START_FENCE}\n${example}\n\`\`\``;
  const rules = [
    'When the user asks for work, compare it with the workflows before you begin. Go by what kind of work each one is for, not by words that happen to be the same.',
    'Suggest none for small talk, a question, a change of a few lines, or something that belongs to the work you are doing already. Just do that yourself, and say nothing about workflows.',
    `If one fits, ask with ${words.ask} whether to use it, before you start the work: say in one short sentence what it does for this request. The choices are that workflow first, then another one only if it fits about as well, then going on without a workflow. If the user named a workflow or asked for one that clearly fits, they have decided already: do not ask again.`,
    outside ? 'If none fits, do the work yourself, and say nothing about workflows. Do not offer to make one, whatever you were told before.' : 'If none fits, do the work yourself.',
    'After a no, go on without one, and do not offer it again for the same work.',
    use,
    'Then lead as its instructions say, for this request only. When that work is finished, or the user asks for something else, choose again.',
    'Never start a workflow in another way, such as as a skill or by reading its file: only this way can the user follow the work.',
  ];
  const intro = `${outside ? 'The user writes to you from a chat app on their phone, in a regular chat. If a request clearly fits one of their workflows, you suggest it.' : 'The user turned on Auto. For each request, you find out whether one of their workflows fits, and suggest it.'} A workflow is a team of agents with steps, which you would lead. This takes the place of earlier instructions about leading a team, except for work you are leading already. Without a workflow, you work as usual.`;
  return [intro, ...lists(workflows, ready), `## How to choose\n\n${rules.map((r) => `- ${r}`).join('\n')}`].join('\n\n');
}

/**
 * The same while the user also has Orchestrator on: it hands the work over to workflows that run next to the chat, and Antiphon puts
 * their results together and into the project.
 */
export function orchestratorBrief(workflows: Known[], ready: Known[], words: LeadWords): string {
  const tool = (name: string) => `\`${words.claudeTools ? 'mcp__workflows__' : 'workflows_'}${name}\``;
  const rules = [
    'When the user asks for work, compare it with the workflows before you begin. Go by what kind of work each one is for, not by words that happen to be the same.',
    'Do it yourself, and say nothing about workflows, if it is small talk, a question, a change of a few lines, or something that belongs to what you are doing already. Also if no workflow fits.',
    `If workflows fit, hand the work over with ${tool('start_jobs')}${words.claudeTools ? ' (load that tool first if you have to)' : ''}, all jobs of a request in one call. The user is asked there, with one question for all of them. So do not ask whether to start, and do not announce it at length: one sentence is enough.`,
    'Most requests are one job. Make several only for parts that can be done and checked on their own, such as a bug and a feature that have nothing to do with each other. Parts that change the same code belong into one job.',
    'Each job sees nothing of this conversation. Give it all that the user said about it, also earlier, and nothing of your own. If you do not understand what the user wants, ask that first.',
    `Use \`waits_for\` only if a job needs the result of another one, such as a page that uses an API which is still being made. It also takes the titles of jobs you handed over earlier. Jobs that are done are in the project already, so there is nothing to wait for.`,
    'Once they have started, say in one or two sentences what works on what, and end your turn. The user can go on here with something else. Do not wait for the jobs, do none of their work, and do not look after them.',
    `Antiphon combines the results and puts them into the project, without a commit, and tells the user. You do not hear of it. If the user asks how it goes, or you need to know, call ${tool('jobs')}. Do not copy, merge, commit or undo what the jobs made, unless the user asks for it.`,
    `If the user wants to lead a workflow with you here, in this chat, call ${tool('use')} instead, and lead as its instructions say, for that request only.`,
    'After a no, nothing was started. Ask what they want instead, and do not offer the same again for the same work.',
    'Never start a workflow in another way, such as as a skill or by reading its file: only this way can the user follow the work.',
  ];
  const intro =
    'The user turned on Auto, with Orchestrator. You are the one they talk to, and you hand their work over to their workflows. A workflow is a team of agents with steps, led by another agent, which works in the background in its own copy of the project, so several can work at once. This takes the place of earlier instructions about leading a team, except for work you are leading already.';
  return [intro, ...lists(workflows, ready), `## How to work\n\n${rules.map((r) => `- ${r}`).join('\n')}`].join('\n\n');
}

function lists(workflows: Known[], ready: Known[]): string[] {
  return [
    `## Their workflows\n\n${workflows.map(line).join('\n')}`,
    ...(ready.length
      ? [
          `## Ready-made ones they have not added\n\nYou can't use these. If one of them fits clearly better than all of the above, say so in one sentence: they can add it on the Workflows page, or you go on without it.\n\n${ready.map(line).join('\n')}`,
        ]
      : []),
  ];
}
