import { START_FENCE, type AgentId } from '../agents/common/abilities';
import { CLAUDE_LEADS } from '../agents/claude/leading';
import type { Member, Step, Workflow } from './api';
import { MODELS, stepName } from './edit';

/** How an agent leads: what its tools are called. */
export interface LeadWords {
  id: AgentId;
  /** The rule about starting an agent. */
  start: string;
  /** Starting one agent. */
  call: string;
  /** What it asks the user with. */
  ask: string;
  /** Has this extension's tools under the names that Claude knows them by, also one to start other agents, and knows Claude's models. The others have the tools of `ourTools`. */
  claudeTools: boolean;
  /** `start` already says where the number of the step goes. */
  numbered?: boolean;
  /** It knows none of the agents by name, so each one is told to read its own file. */
  byFile?: boolean;
  /** Claude Code's own agents that it doesn't have, and what to start instead. */
  agents?: Record<string, { name: string; task?: string }>;
}

/** Where the instructions of an agent are. */
export interface AgentFile {
  name: string;
  file: string;
}

/**
 * What the team lead is told: who is on the team and how the work goes, step by step.
 * The user's request is not in it: the slash command puts it at the end, and team mode
 * puts the brief in front of the user's own message. `files` are those of its agents, for a lead that may not know them, and `leadFile` the one it leads by.
 */
export function leadBrief(from: Workflow, words = CLAUDE_LEADS, files: AgentFile[] = [], leadFile?: string): string {
  const w = { ...from, steps: from.steps.map((s) => ({ ...s, members: s.members.map((m) => ownOf(m, words.id)) })) };
  const parts = [
    'You are the team lead. The user talks only to you. You hand out the work to the agents named below and pass their results on.',
    'Follow the steps below when the user asks for work that fits them. For small talk, a simple question or a quick follow-up, just answer: do not start the team.',
  ];
  if (w.description.trim()) parts.push(`What this team is for: ${w.description.trim()}`);
  if (w.lead.agent) parts.push(leadAgent(w.lead.agent, leadFile));
  if (w.lead.instructions.trim()) parts.push(w.lead.instructions.trim());
  const rules = rulesFor(words);
  if (files.length) rules.push(words.byFile ? agentFiles(files) : unknownAgents(files));
  if (!words.claudeTools && w.name)
    rules.push(`These instructions may also be offered as a skill or command called \`${w.name}\`. You already have them, so do not open it, and tell every agent not to either.`);
  if (!words.claudeTools && w.steps.some((s) => s.members.some((m) => m.by))) rules.push(otherAgentsByText(words));
  if (words.claudeTools && w.steps.some((s) => s.members.some((m) => m.by))) rules.push(OTHER_AGENTS + (w.steps.some((s) => s.members.some((m) => m.by && (m.model || m.effort))) ? OTHER_MODELS : ''));
  if (w.track && !words.numbered) rules.push(`Begin the \`description\` of every ${words.call} with the number of its step, such as "Step 2: review the report".`);
  rules.push(!w.track ? LAST_WORDS : words.claudeTools ? ON_THE_BOARD : onOurBoard);
  parts.push(`## How to lead\n\n${rules.map((r) => `- ${r}`).join('\n')}`, '## Steps');
  w.steps.forEach((s, i) => parts.push(step(w, s, i, words)));
  return parts.join('\n\n');
}

const doesItFit = (words: LeadWords) =>
  'First check that this workflow fits the request. Small differences are fine: adapt them in your plan. If it clearly does not fit, do not force it and do not start any agents. ' +
  `Call \`${words.claudeTools ? 'mcp__workflows__list' : 'workflows_list'}\` if you have it, tell the user in a sentence what does not fit, and ask with ${words.ask} how to go on, your suggestion first: another workflow that fits, a new one for this kind of work (with any agents, skills or hooks it needs), or going on without a workflow. Then help them with what they choose.`;

/** Also for the plugin's team. */
export const DOES_IT_FIT = doesItFit(CLAUDE_LEADS);

/** Also for the plugin's team. */
export const PLAN_FIRST =
  'Make a plan before you start the first agent. Look at what you need to know for it, and settle what is unclear with the user. The plan says, for this request: the goal, what each step will do and which agent does it, and how the result is checked. ' +
  'Keep it short. Show it to the user, then start; wait for a yes only where the steps ask for one. If the work turns out differently, tell the user what changes in the plan.';

/** Everything an agent has read and done is paid for again with each of its steps. */
const NEW_TASK_NEW_AGENT =
  'Give every new task to a new agent, also when one with the same role has just finished, and also in another round of a step: put what it needs to know into its brief. Go back to a finished agent only with a short question about the work it just did.';

const rulesFor = (words: LeadWords) => [
  doesItFit(words),
  PLAN_FIRST,
  words.start,
  'Agents do not see this conversation. Give each one a brief that stands on its own: the goal, what the user asked for, the files and decisions that matter, what earlier steps found, its own task, and what to report back.',
  `Start all agents of one step at the same time, with several ${words.call}s in one message. Wait until every one of them has reported before you go on. Do the steps in order and skip none.`,
  "Do not do an agent's work yourself. If one fails or its report is not usable, start a new one, once, with the same description and a better brief. If that fails too, tell the user.",
  NEW_TASK_NEW_AGENT,
  "If the user stops an agent, or tells you to stop one, only that one stops: the others go on. Leave it stopped, do not write to it, and do not start another one for the same task by yourself. A later task for its role goes to a new agent. If a step can't be finished without the work that was stopped, ask the user how to go on.",
  `When you need a decision from the user, ask with ${words.ask}.`,
  'At the end, give the user a short summary: what was done, how it was checked, and what is still open.',
];

const OTHER_AGENTS =
  'Some agents below work with another program, such as Copilot. The user chose that, often for a second opinion. Do not use the Agent tool for them: start them with `mcp__team__start`, and pass the program as `with`. It returns at once, so start all agents of the step, then call `mcp__team__wait`, which returns their reports. ' +
  'If you do not have these tools, or the program cannot be used, tell the user, and ask before you use the Agent tool for that work instead.';

const OTHER_MODELS = ' Where a model or effort is given, pass it to `mcp__team__start` as `model` or `effort`.';

/** For a lead without our tools. Antiphon reads the block and passes the reports on. */
const otherAgentsByText = (words: LeadWords) =>
  `Some agents below work with another program, for which the step has a code block that begins with \`${START_FENCE.slice(3)}\`. The user chose that program, often for a second opinion. Never use a ${words.call} for them, and do not run the program yourself. ` +
  'You start them by writing that block into your reply, as normal text and not with a tool: Antiphon, which shows this conversation to the user, reads it and starts them. Copy it as it is, and only write each `prompt`: a brief that stands on its own, as valid JSON. ' +
  'They get the instructions of their role by themselves. The user does not see the block, so also say in a sentence what you hand out. ' +
  'After the block, wait for the agents of your own in this step, if there are any, and then end your turn, also if another rule here says to go on. The reports of the others come to you as the next message, however long that takes. Until then do not guess their results, do not do their work, and do not start the next step. ' +
  'If the program cannot be used, tell the user, and ask before you give that work to an agent of your own.';

const agentFiles = (files: AgentFile[]) =>
  `These agents are described in files. Tell each of them to read its file first and to work as it says: ${files.map((f) => `${f.name}: ${f.file}`).join('; ')}.`;

const unknownAgents = (files: AgentFile[]) =>
  `If one of these agents is not offered to you, start \`general-purpose\` in its place and tell it to read this file first and work as it says: ${files.map((f) => `${f.name}: ${f.file}`).join('; ')}.`;

/** For a lead without the tool that takes the report in parts. */
const LAST_WORDS =
  'When all is finished, end with a short report. It is kept with this run, so it has to make sense later: what was done, how it was checked and with what result, what the user should look at first (guesses, open problems, risky places), and what is still open. Say only what really happened: name a check that nobody ran as not done.';

/** The tools are only there in Antiphon, and the slash command also works elsewhere. */
export const ON_THE_BOARD =
  "This work has a card on the project's board if you have the tool `start_card` (`mcp__board__start_card`). Call it for every new request, with your plan, as soon as you have one and before you show it to the user. " +
  'The card then moves by itself: do not edit the file of the board for it. When all is finished, call `finish_card`. Only for big work, `task_card` adds cards for its parts. ' +
  'Without these tools, leave the board alone, and do not mention that.';

/** For the others, who also end with what is kept if they forget to finish the card. */
const onOurBoard =
  "This work has a card on the project's board. Call `board_start_card` for every new request, with your plan, as soon as you have one and before you show it to the user. The card then moves by itself: do not edit the file of the board for it. " +
  `When all is finished, call \`board_finish_card\`, then end with your summary for the user: name a check that nobody ran as not done. Only for big work, \`board_task_card\` adds cards for its parts. If you were not told about these tools, leave the board alone, and do not mention that.`;

function leadAgent(ref: string, file?: string): string {
  if (file)
    return `Lead in the way the agent \`${ref}\` is described. Before you start the team, read its instructions once: they are in ${file}. Do not start it as an agent: you take its role. Where it differs from what is written here, this text decides.`;
  const [plugin, name] = ref.includes(':') ? ref.split(/:(.*)/s) : ['', ref];
  const where = plugin ? `the \`agents\` folder of the plugin \`${plugin}\`` : '`.claude/agents` in the project, or else the `agents` folder in the Claude config folder (normally `~/.claude`)';
  return `Lead in the way the agent \`${ref}\` is described. Before you start the team, read its instructions once: they are in the file for \`${name}\` in ${where}. Do not start it as an agent: you take its role. Where it differs from what is written here, this text decides. If you cannot find the file, say so and go on without it.`;
}

function step(w: Workflow, s: Step, index: number, words: LeadWords): string {
  const parts = [`### ${stepName(w, index)}`];
  if (s.instructions.trim()) parts.push(s.instructions.trim());
  if (s.kind === 'approval') {
    parts.push(
      (index ? 'Show the user a short summary of the results so far' : 'Show the user your plan') +
        ` and ask with ${words.ask} whether to go on. Do not go on without a clear yes.` +
        (s.repeat ? '' : index ? ' If they want changes, have the agents of the step before make them, then ask again.' : ' If they want changes, change the plan and ask again.'),
    );
  } else {
    const others = words.claudeTools ? [] : s.members.filter((m) => m.by);
    const own = s.members.filter((m) => !others.includes(m));
    if (others.length) parts.push(startBlock(others, index, own.length > 0));
    if (own.length) {
      const which = own.length === 1 ? 'this agent' : `these ${own.length} agents at the same time`;
      parts.push(`${others.length ? `With ${words.call}s, start ${which}, in the same turn` : `Start ${which}`}:\n\n${own.map((m) => member(m, words)).join('\n')}`);
    }
  }
  if (s.repeat) parts.push(repeat(w, s, s.repeat, words));
  return parts.join('\n\n');
}

/** Ready to copy, because a small model often doesn't follow a description of it. */
function startBlock(members: Member[], index: number, first: boolean): string {
  const entries = members.map((m) =>
    JSON.stringify({ with: m.by, agent: m.agent, ...(m.model && { model: m.model }), ...(m.effort && { effort: m.effort }), description: `Step ${index + 1}: ${m.agent}`, prompt: '<your brief>' }),
  );
  const tasks = members.filter((m) => m.task.trim()).map((m) => `- \`${m.agent}\` with ${m.by}: ${m.task.trim().replace(/\n/g, '\n  ')}`);
  return `${first ? 'First write' : 'Write'} this block into your reply, which starts ${members.length === 1 ? 'an agent' : `${members.length} agents`} of another program:\n\n${START_FENCE}\n[${entries.join(',\n ')}]\n\`\`\`${tasks.length ? `\n\nWhat it is for:\n\n${tasks.join('\n')}` : ''}`;
}

function repeat(w: Workflow, s: Step, { step: id, maxRounds }: NonNullable<Step['repeat']>, words: LeadWords): string {
  const to = stepName(
    w,
    w.steps.findIndex((x) => x.id === id),
  );
  const times = maxRounds === 1 ? 'once' : `${maxRounds} times`;
  return s.kind === 'approval'
    ? `If they want changes, go back to ${to}, pass on what they said, and work through the steps from there again. Do this at most ${times}, then ask the user how to continue.`
    : `If this step finds real problems (something is wrong, missing or fails; not a matter of taste), go back to ${to}, pass on the findings word for word, and work through the steps from there again. Do this at most ${times}. If real problems are left after that, stop and ask the user with ${words.ask} what to do.`;
}

/** One that is set to the agent that leads is its own, unless it needs a session for its model. */
export function ownOf(m: Member, lead: AgentId): Member {
  if (m.by !== lead) return m;
  // Claude can pass the short names of its models on to its agents.
  if (lead === 'claude') return { ...m, by: undefined, model: MODELS.includes(m.model) ? m.model : '' };
  return m.model || m.effort ? m : { ...m, by: undefined };
}

function member(m: Member, words: LeadWords): string {
  const other = m.by ? undefined : words.agents?.[m.agent];
  // The names of models are Claude's, or those of the agents it can start.
  const settings = words.claudeTools ? [m.by && `with: \`${m.by}\``, m.model && `model: \`${m.model}\``, m.effort && `effort: \`${m.effort}\``].filter(Boolean).join(', ') : '';
  const task = [m.task.trim(), other?.task].filter(Boolean).join(' ').replace(/\n/g, '\n  ');
  return `- \`${other?.name ?? m.agent}\`${settings && ` (${settings})`}${task && `: ${task}`}`;
}
