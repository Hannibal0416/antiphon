import { chatRequest, CLAUDE_MAKES, hookRequest, type Maker } from '../library/chat';
import { hooksFile } from '../library/hooks';
import { newDir } from '../library/places';
import { listAgents, type Places } from '../library/store';
import { listSkills } from '../library/skills';
import type { OnFail, SavedWorkflow, Step, Workflow } from '@antiphon/shared/workflows/api';
import { HELPER_AGENTS, type AgentId, type RunsWith } from '@antiphon/shared/agents/common/abilities';
import { BUILT_IN, EFFORTS, MODELS, cleanWorkflow, emptyWorkflow, missingAgents } from '@antiphon/shared/workflows/edit';
import { flowText } from '@antiphon/shared/workflows/flow';
import { ABOUT_BLOCKS, arrange, type AroundSteps } from './arrange';
import { listWorkflows, saveWorkflow } from './store';
import { knownServers } from '../mcp/servers';
import { allServers, serverPlan } from '@antiphon/shared/workflows/servers';
import type { Job } from '../runs/orchestra';
import type { Team, TeamChoice } from './teamChoice';

/** A workflow as Claude describes it: without IDs, and with steps counted from 1. */
export interface WorkflowIdea {
  name: string;
  description: string;
  lead?: string;
  steps: {
    title: string;
    approval?: boolean;
    instructions?: string;
    agents?: { agent: string; task: string; model?: string; effort?: string; with?: string; skills?: string[]; mcp?: string[] }[];
    back_to?: number;
    max_rounds?: number;
    makes?: string;
    run_after?: { command: string; if_it_fails?: OnFail; max_rounds?: number }[];
  }[];
  /** Conditions and loops around them. */
  blocks?: AroundSteps[];
  personal?: boolean;
}
export type Creatable = 'agent' | 'skill' | 'hook';

/** What Claude can do to find, make and switch workflows. The answers are for Claude; a problem is thrown. */
export interface WorkflowTools {
  list(): string;
  howToCreate(what: Creatable, personal: boolean): string;
  save(idea: WorkflowIdea): string;
  /** `request` is what the user asked for. */
  use(name: string, request?: string): string;
  /** Lets one work in the background, after the user's yes. Missing where that can't be. */
  start?(name: string, request: string): Promise<string>;
  /** Hands over several jobs at once, after one yes of the user. Missing where that can't be. */
  startJobs?(jobs: Job[]): Promise<string>;
  /** How these jobs are. */
  jobs?(): string;
  /** After `use`, once its MCP servers are there. Resolves with what to add to the answer. */
  settled?(): Promise<string | undefined>;
}

interface Host {
  places(): Places;
  teams: Pick<TeamChoice, 'state' | 'current'>;
  /** Switches the panel to this team; nothing for a regular chat. */
  choose(file: string | undefined): void;
  /** With Auto: leads it for this request only. */
  useOnce(name: string, request?: string): Team;
  /** See WorkflowTools. */
  start?(name: string, request: string): Promise<string>;
  startJobs?(jobs: Job[]): Promise<string>;
  jobs?(): string;
  saved(): void;
  /** Gives the agent the MCP servers of the workflow that counts now, see Conversation.serversSwitched. */
  switched?(): Promise<string | undefined>;
  /** The agent that makes them with the user; Claude if this is missing. */
  maker?(): Maker;
}

export class WorkflowHelper implements WorkflowTools {
  constructor(private readonly host: Host) {}

  list(): string {
    return `${this.known()}\n\n## Making a new one\n${howTo(this.maker.claude)}`;
  }

  private get maker(): Maker {
    return this.host.maker?.() ?? CLAUDE_MAKES;
  }

  /** The workflows and agents there are. */
  known(): string {
    const { state } = this.host.teams;
    const own = new Map(this.own().map((w) => [w.file, w]));
    const workflows = state.items.map((i) => {
      const w = own.get(i.file);
      const steps = w && flowText(w, (s) => (s.kind === 'approval' ? 'the user approves' : `${s.title || 'step'} (${s.members.map((m) => m.agent).join(', ')})`));
      return `- ${i.name}${i.file === state.active ? ' (in use now)' : ''}: ${i.description || 'no description'}${steps ? `. ${steps}` : ''}`;
    });
    const agents = listAgents(this.host.places()).filter((a) => !a.hidden && !a.problem);
    const worksWith = (a: { by?: RunsWith }) => (a.by ? ` (works with ${HELPER_AGENTS[a.by.agent]})` : '');
    const oneLine = (s: string) => s.replace(/\s+/g, ' ').slice(0, 160);
    const skills = this.skills();
    return [
      `## Workflows\n${workflows.join('\n') || 'None yet.'}`,
      `## MCP servers\n${knownServers().join(', ')}`,
      ...(skills.length ? [`## Skills\n${skills.map((s) => `- ${s.name}: ${oneLine(s.description)}`).join('\n')}`] : []),
      `## Agents\n${[...agents, ...BUILT_IN].map((a: { ref: string; description: string; by?: RunsWith }) => `- ${a.ref}${worksWith(a)}: ${oneLine(a.description)}`).join('\n')}`,
    ].join('\n\n');
  }

  howToCreate(what: Creatable, personal: boolean): string {
    const places = this.host.places();
    const source = personal ? 'user' : 'project';
    if (what === 'hook') return hookRequest({ idea: '' }, hooksFile(places, source), true, this.maker).note;
    const dir = newDir(places, what === 'skill' ? 'skills' : 'agents', source);
    return chatRequest({ what, idea: '', source }, { dir, forWorkflow: true }, this.maker).note;
  }

  save(idea: WorkflowIdea): string {
    const w = workflowOf(idea);
    const missing = missingAgents(
      w,
      listAgents(this.host.places()).map((a) => a.ref),
    );
    if (missing.length) throw new Error(`there is no agent named ${missing.join(', ')}. Use one from the list, or make it first`);
    const skills = new Set(this.skills().map((s) => s.name));
    const unknown = [...new Set(w.steps.flatMap((s) => s.members.flatMap((m) => m.skills ?? [])))].filter((s) => !skills.has(s));
    if (unknown.length) throw new Error(`there is no skill named ${unknown.join(', ')}. Use one from the list, or make it first`);
    const strangers = allServers(serverPlan(w)).filter((s) => !knownServers().includes(s));
    if (strangers.length) throw new Error(`there is no MCP server named ${strangers.join(', ')}. Use one from the list, or ask the user to add it on the Workflows page first`);
    const { name } = saveWorkflow(this.host.places(), { source: idea.personal ? 'user' : 'project', workflow: w });
    this.host.saved();
    return `Saved as /${name}. It is on the Workflows page, where the user can change it. Offer to use it now; if they want that, call \`use\`.`;
  }

  use(name: string, request?: string): string {
    if (this.host.teams.current?.auto) {
      if (!name.trim()) return 'Go on without a workflow.';
      const { name: used, brief } = this.host.useOnce(name, request);
      return `Lead ${used} for this request, and go on with it right away. For this work, only this counts for leading:\n\n${brief}`;
    }
    const wanted = name.replace(/^\//, '').trim().toLowerCase();
    if (!wanted) {
      this.host.choose(undefined);
      return 'This is a regular chat again. You are no longer the team lead: do the work yourself.';
    }
    const item = this.host.teams.state.items.find((i) => i.name.toLowerCase() === wanted);
    if (!item) throw new Error(`there is no workflow named ${name}`);
    this.host.choose(item.file);
    return `The user is switched to ${item.name}. If you made any of its agents in this conversation, they can only be started from the user's next message on: ask them to say "go". Otherwise go on with their request right away. From now on, only this counts for leading:\n\n${(this.host.teams.current as Team).brief}`;
  }

  async settled(): Promise<string | undefined> {
    return this.host.switched?.();
  }

  get start(): WorkflowTools['start'] {
    const { start } = this.host;
    return start && ((name, request) => start(name, request));
  }

  get startJobs(): WorkflowTools['startJobs'] {
    const { startJobs } = this.host;
    return startJobs && ((jobs) => startJobs(jobs));
  }

  get jobs(): WorkflowTools['jobs'] {
    const { jobs } = this.host;
    return jobs && (() => jobs());
  }

  /** By the names that agents know them by. */
  private skills(): { name: string; description: string }[] {
    const all = listSkills(this.host.places()).map((s) => ({ name: s.plugin ? `${s.plugin}:${s.name}` : s.name, description: s.description }));
    return all.filter((s, i) => all.findIndex((x) => x.name === s.name) === i);
  }

  private own(): SavedWorkflow[] {
    const { cwd, configDir, home } = this.host.places();
    return listWorkflows(cwd, configDir, home);
  }
}

export function workflowOf(idea: WorkflowIdea): Workflow {
  const steps = idea.steps.map((s, i): Step => {
    const kind = s.approval ? 'approval' : 'agents';
    return {
      id: `s${i + 1}`,
      kind,
      title: s.title,
      instructions: s.instructions ?? '',
      members: (s.approval ? [] : (s.agents ?? [])).map((m) => ({
        agent: m.agent,
        task: m.task,
        model: m.model ?? '',
        effort: (m.effort ?? '') as '',
        by: m.with as AgentId,
        ...(m.skills?.length && { skills: m.skills }),
        ...(m.mcp?.length && { mcp: m.mcp }),
      })),
      ...(s.makes && { makes: s.makes }),
      ...(s.run_after?.length && { hooks: s.run_after.map((h) => ({ command: h.command, onFail: h.if_it_fails ?? 'fix', ...(h.max_rounds !== undefined && { maxRounds: h.max_rounds }) })) }),
      ...(s.back_to && { repeat: { step: `s${s.back_to}`, maxRounds: s.max_rounds ?? 3 } }),
    };
  });
  const flow = arrange(
    steps.map((s) => s.id),
    idea.blocks ?? [],
  );
  return cleanWorkflow({
    ...emptyWorkflow(),
    name: idea.name,
    description: idea.description,
    lead: { agent: '', instructions: idea.lead ?? '' },
    steps,
    ...(flow && { flow }),
  })!;
}

/** Also given when the user starts from the Workflows page. */
const howTo = (claude: boolean) =>
  [
    'A workflow is for a kind of work, not for one request, so leave the details of this request out of it.',
    "Keep it small: usually two to five steps. Agents that do not need each other's results go in one step and work at the same time. Let another agent check the result, and send problems back to the step that can fix them (`back_to`). Add an approval where a wrong turn would be costly.",
    ABOUT_BLOCKS,
    'If a step has to pass a check that a command can do, such as the tests or the linter, put that command in its `run_after`: it then runs every time, whatever the lead decides, and its output goes back to the step until it passes. Use only commands that the project has.',
    'If an agent needs an MCP server, such as one that controls a browser, name it in its `mcp`; Antiphon connects it for this work. Use only those from the list. If another one is needed, the user adds it in the editor of a workflow: leave that to them.',
    'If an agent needs a skill only for this work, name it in its `skills`, instead of making another agent.',
    'Use agents from the list above where they fit. `general-purpose` with a clear task is often enough. Make a new agent only for a role that needs instructions of its own; a skill for knowledge or a way of working that several agents or conversations need; a hook for something that must happen every time without anyone thinking of it, such as formatting. Most workflows need no new skills or hooks: suggest one only if you can say what it is good for here.',
    'Show the user the steps, who does what, and what would be new, and get their OK. For each new agent, skill or hook, call `how_to_create` and follow it, before you save the workflow. Then call `save`.',
    ...(claude
      ? [
          `Claude's models can be ${MODELS.join(', ')}, efforts ${EFFORTS.join(', ')}; leave them out unless there is a reason.`,
          'An agent can work with Copilot, Codex, Antigravity or Grok instead of Claude (`with`), for example to review what Claude made. Each needs an account of its own, so do that only if the user wants it. `model` and `effort` are then those of that program: give them only if the user named them.',
        ]
      : [
          `The agents of a step work with whoever leads. One can work with another program (\`with\`: ${Object.keys(HELPER_AGENTS).join(', ')}), for example to review what the first one made. Each needs an account of its own, so do that only if the user wants it. \`model\` and \`effort\` (${EFFORTS.join(', ')}) are then those of that program: give them only together with \`with\`, and only if the user named them.`,
        ]),
  ]
    .map((l) => `- ${l}`)
    .join('\n');

/** What Claude is told when the user describes a new workflow on the page. */
export function workflowRequest(idea: string, personal: boolean): { text: string; note: string } {
  const what = idea.trim();
  return {
    text: what ? `Help me create a workflow: ${what}` : 'Help me create a workflow.',
    note: `<create_request>The user pressed a button to create a workflow (a team of agents with steps) with you in this conversation. Do this yourself, even if you lead an agent team.\n\nCall \`mcp__workflows__list\` first: it shows the agents and workflows there are, and how to make one. Ask what you need to know with AskUserQuestion, a few short questions at a time, and skip what is already clear.${personal ? ' Save it with `personal`, for all projects of the user.' : ' Save it for this project.'}</create_request>`,
  };
}

/** For a regular chat; a team lead is told in its brief. */
export const suggestWorkflows = (w: { list: string; use: string; start?: string; ask: string; never: string }): string =>
  `
# Workflows
The user can save workflows: teams of agents with steps. Before you start bigger work in a regular chat (several parts, or worth an independent check), call \`${w.list}\` once. If one of the workflows fits, ask with ${w.ask} whether to use it, and say in a few words why. If none fits and the user is likely to do this kind of work again, offer to make one, with any agents, skills or hooks it needs. Going on without one is always an option. Workflows are among your skills too, as commands. Never start one ${w.never}: the user decides whether to use a workflow, and only \`${w.use}\` lets them follow its work. Offer at most once for a piece of work, not again after a no, and never for small tasks or questions.${w.start ? ` If they want one to work in the background or next to this conversation, call \`${w.start}\` instead: another agent leads it, so do not do that work or wait for it.` : ''}
`.trim();
