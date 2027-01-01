import type { ProjectCopy, Run } from '@antiphon/shared/runs/api';
import { lostAgents, lostText, NOT_DONE_SINCE } from '@antiphon/shared/runs/lost';
import { failedHooksNote, loopNote } from '@antiphon/shared/runs/progress';
import type { TrackedTeam } from '../board/workTracker';
import { listSkills } from '../library/skills';
import { listAgents } from '../library/store';
import { AUTO, type ReadyWorkflow, type TeamItem, type Workflow } from '@antiphon/shared/workflows/api';
import { autoBrief, orchestratorBrief } from './auto';
import { CLAUDE_LEADS } from '@antiphon/shared/agents/claude/leading';
import { leadBrief, ownOf, type AgentFile, type LeadWords } from '@antiphon/shared/workflows/brief';
import { asInFile, COMPACT_AT } from '@antiphon/shared/workflows/edit';
import { serverPlan, withStepServers, type ServerPlan } from '@antiphon/shared/workflows/servers';
import { listWorkflows } from './store';
import { openspecTeam } from './openspecTeam';

/** What the lead of a team is told, and how to follow its work. */
export interface Lead {
  brief: string;
  track: TrackedTeam;
  /** How many tokens the conversation may take before it is summarized. Missing = the agent decides. */
  compactAt?: number;
  /** Which of its agents get which MCP servers. */
  servers?: ServerPlan;
}

/** The team that is led now. With Auto there is none until one is found for a request. */
export interface Team extends Partial<Lead> {
  name: string;
  brief: string;
  auto?: boolean;
}

function trackedTeam(w: Workflow): TrackedTeam {
  const steps = w.steps.map((s, i) => ({
    title: s.title.trim() || `Step ${i + 1}`,
    agents: s.members.map((m) => m.agent),
    ...(w.flow && { id: s.id, ...(s.makes && { makes: s.makes }) }),
    ...(s.hooks?.length && { hooks: s.hooks }),
  }));
  return { name: `/${w.name}`, steps, ...(w.flow && { flow: w.flow }), offBoard: !w.track };
}

const knownOf = (x: TeamItem & Lead) => ({ name: x.name, description: x.description, steps: x.track.steps.map((s) => s.title) });

const limitOf = (w: Workflow) => (w.compactAt ?? COMPACT_AT) || undefined;

export const TEAM_OFF = '<agent_team>The user switched back to regular chat. You are no longer the team lead: ignore the earlier team instructions and work as usual.</agent_team>';

export function teamNote(brief: string): string {
  return tagged(`The user turned on an agent team, and you are its team lead. This applies to their messages from now on, until they switch it off or choose another team.\n\n${brief}`);
}

export const autoNote = (brief: string): string => tagged(brief);

/** For a workflow that was started with its slash command. */
export function commandNote(brief: string): string {
  return tagged(`For this request, you lead an agent team.\n\n${brief}`);
}

/** Right after the conversation was summarized, which can be in the middle of the work. */
export function compactedNote(brief: string, run?: Run): string {
  const loops = run && loopNote(run);
  return tagged(
    `This conversation was just summarized to save space. These are your team instructions again, in full. If the work they were for is not finished, go on from where it is: do not repeat what is done.${loops ? `\n\n${loops}` : ''}\n\n${brief}`,
  );
}

export const reportNote = (reports: string): string => tagged(`These agents have finished. Go on with the work from here.\n\n${reports}`);

/** `result` is from the commands after a step. */
export const commandsNote = (result: string): string => tagged(result);

/** So many titles are named in the note, to keep it short. */
const MAX_NAMED = 20;

/** Agents that the lead started itself. Those of another program keep the model they were given. */
function lostNote(run: Run): string {
  const lost = lostAgents(run);
  if (!lost.length) return '';
  const named = lost.slice(0, MAX_NAMED).map((a) => JSON.stringify(a.title.length > 100 ? `${a.title.slice(0, 100)}…` : a.title));
  const more = lost.length > named.length ? ` and ${lost.length - named.length} more, which you can tell from your plan` : '';
  const own = run.model && lost.some((a) => a.failure!.kind === 'limit' && !a.by);
  return ` ${lostText(lost)}, and ${NOT_DONE_SINCE}: ${named.join(', ')}${more}. Look whether that work was done in another way, and give what is missing to new agents, under the same descriptions.${own ? ` The user chose the model ${run.model} to go on with because of the limit, so start those agents with it too, also if their files name another one.` : ''}`;
}

export function resumeNote(run: Run): string {
  const { steps, at, request } = run;
  const loops = loopNote(run);
  const failed = failedHooksNote(run);
  const where = steps[at] ? `It stopped at step ${at + 1} of ${steps.length}, ${JSON.stringify(steps[at].title)}.` : 'It stopped before the first step.';
  return tagged(
    `The user resumes the workflow's work on this request: ${JSON.stringify(request)}\n\n${where} Agents that had not reported by then were stopped.${lostNote(run)}${failed && ` ${failed}`}${loops ? `\n\n${loops}\n\n` : ' '}See what is already there, start again what is missing, and go on from that step. Don't repeat what is done.`,
  );
}

export const copyNote = ({ root, base, uncommitted }: ProjectCopy): string =>
  tagged(
    `This work has a copy of the project of its own: the git worktree ${root}, made from ${uncommitted ? `the project as it was then, with changes of the user that are not committed. Those are not your work, and nobody has agreed to publish them. So if the workflow says that you commit or push, commit only what this work changed, also in a file where both are: \`git diff ${base} -- <file>\` shows only that. Tell each agent that commits about this, too` : 'the last commit'}. Other work goes on in the project at the same time, so read and change files only in this copy, also through your agents. ` +
      `Files that git ignores are not in it, so install dependencies if they are needed. The user takes over the changes when you are done: don't commit, push or merge unless the request or the workflow says so. The user is not watching: ask only what you can't decide.`,
  );

const tagged = (text: string) => `<agent_team>${text.replaceAll('</agent_team>', '<\\/agent_team>')}</agent_team>`;

/** Remembers whether this project uses a regular chat or a team, and which one. */
export class TeamChoice {
  constructor(
    private readonly o: {
      cwd: () => string;
      configDir: () => string;
      /** The user's own home folder if this is missing. */
      home?: string;
      recall: () => string | undefined;
      remember: (file: string | undefined) => void;
      /** How the agent the user talks to leads; Claude's way if this is missing. */
      leads?: () => LeadWords;
      /** Whether the plugin's team is tracked on the board; a workflow says so itself. */
      trackPlugin?: () => boolean;
      /** The ready-made workflows, also those the user has. */
      ready?: () => ReadyWorkflow[];
      /** Whether Auto hands work over to workflows in the background. */
      orchestrates?: () => boolean;
    },
  ) {}

  /** The chat is used from a chat app, see `suggest`. */
  private suggesting = false;

  /**
   * The user talks to the regular chat from a chat app: the agent then suggests one of their workflows when a request
   * fits one, whatever agent it is, as the menu is out of reach there. A choice in the menu counts more. It ends when
   * the user is back at VS Code, or hasn't written from there for a while.
   */
  suggest(isUsed: boolean): void {
    this.suggesting = isUsed;
  }

  /** For the menu. `active` is empty for a regular chat, also if the chosen workflow is gone. */
  get state(): { items: TeamItem[]; active?: string } {
    const items = this.teams().map(({ file, name, description }) => ({ file, name, description }));
    const chosen = this.o.recall();
    return { items, active: (chosen === AUTO && items.length) || items.some((i) => i.file === chosen) ? chosen : undefined };
  }

  /** Read again each time, so a workflow that was just edited counts at once. */
  get current(): Team | undefined {
    const chosen = this.o.recall();
    if (!chosen && !this.suggesting) return undefined;
    const teams = this.teams();
    if (!chosen) return teams.length ? { name: 'Regular chat', auto: true, brief: autoBrief(teams.map(knownOf), [], this.leads, true) } : undefined;
    // No limit of its own: until a workflow is found for a request, this is the user's regular chat, with their own setting.
    if (chosen === AUTO) return teams.length ? { name: 'Auto', auto: true, brief: this.auto(teams) } : undefined;
    const team = teams.find((x) => x.file === chosen);
    return team && { name: team.name, brief: team.brief, track: team.track, compactAt: team.compactAt, ...(team.servers && { servers: team.servers }) };
  }

  /** By its name in the menu, for Auto. */
  find(name: string): (Lead & { name: string }) | undefined {
    const wanted = name.replace(/^\//, '').trim().toLowerCase();
    return this.teams().find((x) => x.name.toLowerCase() === wanted);
  }

  choose(file: string | undefined): void {
    this.o.remember(file);
  }

  /** By the name of its slash command, whether or not it is chosen. */
  command(name: string): Lead | undefined {
    const w = listWorkflows(this.o.cwd(), this.o.configDir(), this.o.home).find((x) => x.name === name);
    return w && this.lead(w);
  }

  private auto(teams: (TeamItem & Lead)[]): string {
    const mine = new Set(teams.map((x) => x.name));
    const ready = (this.o.ready?.() ?? []).filter((r) => !mine.has(r.id)).map((r) => ({ name: r.id, ...r }));
    // Nobody can say yes to that from a chat app.
    const orchestrates = !this.suggesting && !!this.o.orchestrates?.();
    return (orchestrates ? orchestratorBrief : autoBrief)(teams.map(knownOf), ready, this.leads);
  }

  private teams(): (TeamItem & Lead)[] {
    const places = { cwd: this.o.cwd(), configDir: this.o.configDir() };
    const own = listWorkflows(places.cwd, places.configDir, this.o.home).map((w) => ({ ...w, ...this.lead(w) }));
    // The plugin is written for Claude Code.
    const plugin = this.leads.claudeTools ? openspecTeam(places, this.o.trackPlugin?.() ?? true) : undefined;
    return plugin ? [...own, plugin] : own;
  }

  private lead(w: Workflow): Lead {
    const servers = serverPlan(this.withPrograms(w));
    return { brief: this.brief(w), track: trackedTeam(w), compactAt: limitOf(w), ...(servers && { servers }) };
  }

  private get leads(): LeadWords {
    return this.o.leads?.() ?? CLAUDE_LEADS;
  }

  /** With the program of each agent, as this lead sees it. */
  private withPrograms(w: Workflow, agents = listAgents({ cwd: this.o.cwd(), configDir: this.o.configDir() })): Workflow {
    return { ...w, steps: w.steps.map((s) => ({ ...s, members: withStepServers(s.members, s.mcp).map((m) => ownOf(asInFile(m, agents), this.leads.id)) })) };
  }

  /** Claude Code knows all agents by name; another lead may not know personal ones and those of plugins. */
  private brief(saved: Workflow): string {
    const { leads } = this;
    const agents = listAgents({ cwd: this.o.cwd(), configDir: this.o.configDir() });
    const w = this.withPrograms(saved, agents);
    const lead = agents.find((a) => a.ref === w.lead.agent && !a.hidden)?.file;
    const wanted = new Set(w.steps.flatMap((s) => s.members.flatMap((m) => m.skills ?? [])));
    const skills = wanted.size ? listSkills({ cwd: this.o.cwd(), configDir: this.o.configDir() }).map((s): AgentFile => ({ name: s.plugin ? `${s.plugin}:${s.name}` : s.name, file: s.file })) : [];
    const skillFiles = skills.filter((s, i) => wanted.has(s.name) && skills.findIndex((x) => x.name === s.name) === i);
    if (leads.claudeTools) return leadBrief(w, leads, [], lead, skillFiles);
    // Those that work with another program get their instructions by themselves.
    const used = new Set(w.steps.flatMap((s) => s.members.flatMap((m) => (m.by ? [] : [m.agent]))));
    const files = agents.flatMap((a): AgentFile[] => (used.has(a.ref) && !a.hidden ? [{ name: a.ref, file: a.file }] : []));
    return leadBrief(w, leads, files, lead, skillFiles);
  }
}
