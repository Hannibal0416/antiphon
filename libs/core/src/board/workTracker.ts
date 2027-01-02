import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import {
  MAX_FILES,
  type Failure,
  type ProjectCopy,
  type Run,
  type RunAgent,
  type RunFile,
  type RunHook,
  type RunReport,
  type RunState,
  type RunStep,
  type Since,
  type UsageByModel,
} from '@antiphon/shared/runs/api';
import { plus, since } from '@antiphon/shared/runs/usage';
import type { StepHooks } from '../runs/stepHooks';
import { mergeFiles } from '../runs/changes';
import { canBeOver, itemsOf, nextApproval } from '@antiphon/shared/runs/progress';
import { cameToAHalt, failureOfLost, hasNoResult, lostAgents, lostText, notMadeUpFor } from '@antiphon/shared/runs/lost';
import type { TaskInfo } from '@antiphon/shared/types';
import type { FlowNode } from '@antiphon/shared/workflows/api';
import type { GitPlace } from '@antiphon/shared/git';
import type { Work } from '@antiphon/shared/board/api';
import type { LocalBoard, Stage } from './localBoard';
import { cardInMessage } from '@antiphon/shared/board/workMessage';

/** A workflow whose work is followed. */
export interface TrackedTeam {
  name: string;
  steps: RunStep[];
  /** Its conditions and loops, if it has any. */
  flow?: FlowNode[];
  /** Its work gets no card. */
  offBoard?: boolean;
}

/** What the team lead can do with the board itself. The answers are for Claude. */
export interface BoardTools {
  startCard(title: string, plan?: string): string;
  /** `nothingMissing`: what stopped agents left was done in another way. It only counts once the lead was told what is missing. */
  finishCard(summary: string, report?: RunReport, nothingMissing?: boolean): string;
  taskCard(card: { id?: string; title?: string; stage: Stage }): string;
}

export interface FollowChanges {
  before(folder: string): Promise<Since | undefined>;
  since(folder: string, since: Since): Promise<RunFile[] | undefined>;
  /** On which branch it is. */
  place?(folder: string): Promise<GitPlace | undefined>;
}

interface Host {
  /** The board of the open folder, if there is one. */
  board(): LocalBoard | undefined;
  /** The folder that files on cards are named from. */
  folder(): string;
  info(text: string): void;
  /** Who leads, and in which conversation. */
  lead?(): { agent: AgentId; session?: string; cwd?: string };
  /** Keeps it for the list of runs. */
  /** `was` is its state before this change. */
  save?(run: Run, was: RunState): void;
  /** Finds the files that a run changed. Without it, only the edit tools say so. */
  changes?: FollowChanges;
  /** Adds something to a run that isn't followed here any more. */
  late?(id: string, change: Partial<Run>): void;
  /** Runs the commands after the steps. Without it, nobody does. */
  hooks?: Pick<StepHooks, 'look' | 'open' | 'take' | 'stop' | 'prepare'>;
  /** How long to wait for Claude to go on by itself after the last agent has reported. */
  pause?: number;
}

interface Request {
  text: string;
  team: TrackedTeam;
  /** Started with its slash command, so the messages after it don't say which team it is. */
  command: boolean;
  /** It has a card, or that was tried. */
  carded?: boolean;
}

/** What the card says, and the column it goes to. */
const ON_CARD: Record<RunState, { state: Work['state']; stage?: Stage }> = {
  queued: { state: 'working', stage: 'progress' },
  working: { state: 'working', stage: 'progress' },
  waiting: { state: 'waiting', stage: 'review' },
  suspended: { state: 'stopped' },
  aborted: { state: 'stopped' },
  failed: { state: 'stopped' },
  done: { state: 'done', stage: 'done' },
};
/** On a card, whose file may be committed. */
const MAX_ON_CARD = 50;
const MAX_SUMMARY = 4000;

/**
 * Keeps a record of each request a workflow works on, and one card for it on the project's board. It follows what
 * happens in the conversation, so both move even if Claude never thinks of it. They are only made when an agent of
 * the workflow starts, or when the lead says so: small talk makes none.
 */
export class WorkTracker implements BoardTools {
  private request: Request | undefined;
  /** The last message, also if no team was there for it. */
  private asking = '';
  private job: { run: Run; request: Request; begun: boolean } | undefined;
  /** Agents that were seen starting. One that is resumed starts again. */
  private readonly seen = new Set<string>();
  /** When the request that is worked on came, or its run was opened again. Agents from before that belong to other work of the conversation. */
  private cameAt = 0;
  /** When the user last let the work go on. What stopped agents before that is known to them. */
  private wentOn = 0;
  /** When the lead or one of its agents last changed a file. */
  private editedAt = 0;
  /** The run whose lead was told that work of its agents is missing. */
  private toldMissing: string | undefined;
  private running: TaskInfo[] = [];
  private busy = false;
  /** When the turn that goes on now began. */
  private turnBegan = 0;
  /** What each conversation had used in all, by session ID, when it last said so. */
  private readonly totals = new Map<string, UsageByModel>();
  /** What the lead used for a workflow's request before its first agent started, such as for its plan. */
  private early: UsageByModel | undefined;
  /** Some of `early` could not be told apart from what the conversation used before. */
  private earlyPartial = false;
  /** Questions that wait for the user now, and permission prompts: the time when any of them is open counts as waiting. */
  private questions = 0;
  private prompts = 0;
  /** What Claude said since it last used a tool: at the end, that is its summary. */
  private said = '';
  /** The longest thing it said before the first agent started: its plan, unless it writes that down itself. */
  private plan = '';
  private timer: NodeJS.Timeout | undefined;
  private problem = '';
  /** What went wrong in the last turn. It is kept until the next one starts, so that a settle after background agents still fails. */
  private trouble: { problem: string; failure: Failure } | undefined;
  /** How the files were when the run began to work, or went on. */
  private before: { id: string; since: Promise<Since | undefined> } | undefined;
  /** The run that went on here after it had stopped. Where it began isn't known any more. */
  private resumed: string | undefined;
  /** One after the other, so the last one counts. */
  private comparing = Promise.resolve();

  constructor(private readonly host: Host) {}

  /** The one that is worked on, or that stopped here last. */
  get run(): Run | undefined {
    return this.job?.run;
  }

  /** Whose lead talks to the user now, also before its work has begun. */
  get workflow(): string | undefined {
    return this.request?.team.name;
  }

  /** The user called it with its command, or agreed to it for one request. Otherwise it is the team of the whole chat. */
  get isForOneRequest(): boolean {
    return !!this.request?.command;
  }

  // ---- what happens in the conversation

  /** The user sent a message. No team: a regular chat, or a workflow that isn't tracked. */
  requested(text: string, team: TrackedTeam | undefined, command = false): void {
    this.turnStarted();
    const { job, request } = this;
    const sameTeam = team ? request?.team.name === team.name : !command && request?.command;
    // "Yes, go ahead" to the plan is still about what was asked before it.
    if (sameTeam && this.plan && !job && saysGoOn(text)) return;
    this.asking = text;
    this.plan = '';
    const over = job?.run.state === 'done' || job?.run.state === 'aborted';
    const was = request?.team.name;
    if (job?.run.state === 'done') this.job = undefined;
    if (team) this.request = { text, team, command };
    // After a slash command, "yes, go on" is still about its work, until that is over: then this is the regular chat again.
    else if (!command && request?.command && !over) this.request = { ...request, text: job ? text : request.text };
    else this.request = undefined;
    if (this.request?.team.name !== was) {
      this.early = undefined;
      this.earlyPartial = false;
    }
    this.wentOn = Date.now();
    if (!this.job) this.cameAt = this.wentOn;
    // Whatever stopped it, it goes on now.
    if (this.request && this.job && this.job.run.state !== 'aborted') this.put({ state: 'working', problem: undefined });
  }

  /**
   * What the conversation has used in all so far. What it used since it last said so counts for the run that is worked
   * on, also for one that was done in this turn. `fresh`: the conversation is new, so it used nothing before.
   */
  usage(totals: UsageByModel, session: string | undefined, fresh: boolean): void {
    // A turn that crashed or never started reports nothing at all. Kept as a total, the next one would count twice.
    if (!Object.values(totals).some((u) => u.input || u.output || u.cacheRead || u.cacheWrite || u.cost)) return;
    const run = this.job?.run;
    let before = (session && this.totals.get(session)) || (fresh ? {} : undefined);
    if (!before && run && run.session === session) before = run.usageMark;
    if (session) this.totals.set(session, totals);
    if (!run || !this.countsFor(run)) {
      // A workflow's request whose agents haven't started yet.
      if (this.request && before) this.early = plus(this.early, since(totals, before));
      else if (this.request) this.earlyPartial = true;
      return;
    }
    if (!before) return this.put({ usageMark: totals, usagePartial: true });
    this.put({ usage: plus(run.usage, since(totals, before)), usageMark: totals });
  }

  /** What was used since the last time, by the lead or by another agent that works for it. */
  used(part: UsageByModel): void {
    const run = this.job?.run;
    if (run && this.countsFor(run)) this.put({ usage: plus(run.usage, part) });
    else if (this.request) this.early = plus(this.early, part);
  }

  /** What is used now belongs to this run. */
  private countsFor(run: Run): boolean {
    return run.state === 'working' || run.state === 'waiting' || (this.busy && (run.ended ?? 0) >= this.turnBegan);
  }

  /** A workflow was found for this request only. The messages after it are about its work, as after a slash command. */
  teamFound(team: TrackedTeam, request = ''): void {
    this.request = { text: request.trim() || this.asking, team, command: true };
    this.plan = this.said = ''; // that was about the choice
  }

  /** The user switched the team while Claude works on their request. */
  teamChanged(team: TrackedTeam | undefined): void {
    this.request = team && this.asking ? { text: this.asking, team, command: false } : undefined;
  }

  turnStarted(): void {
    clearTimeout(this.timer);
    if (!this.busy) this.turnBegan = Date.now();
    this.busy = true;
    this.trouble = undefined;
    this.forget();
    // The lead goes on, so what its agents left may be done after all.
    if (this.job?.run.failsAt !== undefined) this.put({ failsAt: undefined });
  }

  tasks(list: TaskInfo[]): void {
    const agents = list.filter((t) => t.kind === 'agent' && !t.parent);
    const before = this.running;
    this.running = agents.filter((t) => t.status === 'running');
    let isNew = false;
    for (const t of agents) {
      const key = `${t.id} ${t.startedAt}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      isNew = true;
      this.agentStarted(t, before);
    }
    this.agentsChanged(agents);
    this.othersChanged(list);
    this.lookForHooks();
    // At a usage limit they can all stop before they were ever seen at work, and the turn with them.
    if (this.busy || this.running.length || !(before.length || isNew)) return;
    // The last one in the background is done. Usually Claude goes on by itself now.
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.settle(), this.pause);
  }

  /** `over`: the lead ended its turn, or says that it is done. */
  private lookForHooks(over = false): void {
    const state = this.job?.run.state;
    if (state === 'working' || state === 'waiting') this.host.hooks?.look(over);
  }

  hooksChanged(hooks: RunHook[]): void {
    this.put({ hooks });
  }

  private get pause(): number {
    return this.host.pause ?? 3000;
  }

  text(delta: string): void {
    this.said += delta;
  }

  toolUsed(): void {
    this.forget();
  }

  private forget(): void {
    if (!this.job?.begun && this.said.trim().length > this.plan.length) this.plan = this.said.trim();
    this.said = '';
  }

  edited(file: string, original: string | null): void {
    const run = this.job?.run;
    if (!run || !(run.state === 'working' || (this.busy && run.state === 'done'))) return;
    this.editedAt = Date.now();
    const inside = path.relative(run.cwd ?? run.folder, file);
    const name = inside.startsWith('..') ? file : inside;
    const files = run.files ?? [];
    if (files.length >= MAX_FILES || files.some((f) => f.path === name)) return;
    this.put({ files: [...files, { path: name, made: original === null }] });
  }

  /** Claude asks the user something. */
  asked(): void {
    this.questions++;
    this.waitBegan();
    const run = this.job?.run;
    if (!run || run.state === 'done') return;
    const approval = this.running.length ? undefined : nextApproval(run);
    this.put({ state: 'waiting', ...(approval !== undefined && { at: approval }) });
  }

  /** One question was answered, or given up. The run goes on once none waits any more. */
  answered(): void {
    if (this.questions) this.questions--;
    if (!this.questions && this.job?.run.state === 'waiting') this.put({ state: 'working' });
    this.waitEnded();
  }

  /**
   * A permission prompt. Its time counts as waiting for the user, but the run isn't shown as waiting: that is only for
   * what can be answered elsewhere too. Returns what to call once it is answered.
   */
  permissionAsked(): () => void {
    this.prompts++;
    this.waitBegan();
    let once = false;
    return () => {
      if (once) return;
      once = true;
      if (this.prompts) this.prompts--;
      this.waitEnded();
    };
  }

  private waitBegan(): void {
    const run = this.job?.run;
    if (this.questions + this.prompts === 1 && run && run.state !== 'done') this.put({ waitingSince: Date.now() });
  }

  private waitEnded(): void {
    const run = this.job?.run;
    if (this.questions + this.prompts || !run?.waitingSince) return;
    const from = Math.max(run.waitingSince, run.started);
    this.put({ waited: (run.waited ?? 0) + Math.max(0, Date.now() - from), waitingSince: undefined });
  }

  /** `stopped`: by the user, or by a problem. */
  turnEnded(stopped: boolean, problem = '', failure?: Failure): void {
    this.busy = false;
    // Nobody could hear what comes out. They are run again when the work is resumed.
    if (stopped) this.host.hooks?.stop();
    this.trouble = problem || failure ? { problem, failure: failure ?? { kind: 'other' } } : undefined;
    // The lead can go on for a while after it said that it is done.
    if (this.job?.run.state === 'done') this.compare(this.job.run);
    this.settle(stopped);
  }

  /** A usage limit makes the turn wait for the reset, and then go on by itself. */
  limited(resetsAt: number): void {
    const state = this.job?.run.state;
    if (state === 'working' || state === 'waiting') this.put({ limitUntil: resetsAt });
  }

  /** The conversation is left or closed, and its agents with it. */
  left(): void {
    clearTimeout(this.timer);
    this.suspend();
    this.job = this.request = undefined;
    this.questions = this.prompts = 0;
    this.running = [];
    this.busy = false;
    this.trouble = undefined;
  }

  /** Goes on with one that stopped, whose conversation is open again. */
  resume(run: Run): void {
    this.hold(run);
    this.turnStarted();
    this.wentOn = Date.now();
    this.put({ state: 'working', problem: undefined, others: undefined });
  }

  /** The conversation of one that stopped is open again; the next message goes on with it. */
  hold(run: Run): void {
    this.left();
    this.cameAt = Date.now();
    this.resumed = run.id;
    this.request = { text: run.request, team: { name: run.workflow, steps: run.steps, flow: run.flow, offBoard: !run.card }, command: true, carded: true };
    this.job = { run, request: this.request, begun: true };
  }

  brought(copy: ProjectCopy): void {
    this.put({ copy });
  }

  /** Begins one that is recorded already. */
  begin(run: Run, team: TrackedTeam): void {
    this.left();
    this.turnStarted();
    this.plan = '';
    this.cameAt = this.wentOn = Date.now();
    this.request = { text: run.request, team, command: true };
    this.job = { run, request: this.request, begun: false };
    this.put({ state: 'working' });
  }

  /** The user suspends it or gives it up. Its agents are stopped already. */
  end(how: 'suspended' | 'aborted'): void {
    clearTimeout(this.timer);
    this.host.hooks?.stop();
    this.stopAs(how);
    if (how === 'aborted') this.job = this.request = undefined;
  }

  // ---- the team lead's tools

  startCard(title: string, plan = ''): string {
    if (!this.request || this.request.team.offBoard || !this.host.board()) return NO_CARD;
    const { job } = this;
    if (job && (job.request === this.request || !job.begun)) this.retitle(title);
    else {
      this.suspend();
      this.create(title);
    }
    if (plan.trim()) this.put({ plan: cut(plan) });
    return this.answer('The card is on the board, and moves by itself from here.');
  }

  finishCard(summary: string, report?: RunReport, nothingMissing = false): string {
    const id = this.job?.run.id;
    this.lookForHooks(true);
    const { hooks } = this.host;
    if (hooks?.open) return `The card is not done yet. ${hooks.take() ?? STILL_RUNS}`;
    this.put({ state: 'done', summary: cut(summary), report, nothingMissing: (nothingMissing && this.toldMissing === id) || undefined });
    const lost = this.job ? lostAgents(this.job.run) : [];
    if (!lost.length) return this.answer('The card is done.');
    // The lead may not have noticed, or may have gone on without a word about it.
    this.toldMissing = id;
    return `${this.answer('The card is done.')} But ${lostText(lost)}, and ${STILL_MISSING}: ${titlesOf(lost)}. If you know that all of it was done in another way, finish the card once more with the same report and \`nothing_missing\`. Otherwise tell the user what is missing.`;
  }

  private answer(text: string): string {
    if (this.job?.run.card) return text;
    return this.problem ? `The board could not be changed: ${this.problem}. Go on without it.` : NO_CARD;
  }

  taskCard({ id, title, stage }: { id?: string; title?: string; stage: Stage }): string {
    const board = this.host.board();
    const partOf = this.job?.run.card;
    if (!board || !partOf) return NO_CARD;
    try {
      if (id) board.updateWork(id, title ? { title: titleOf(title) } : {}, stage);
      else if (!title) return 'Give the card a title, or the id of a card to move.';
      else id = board.addWork({ title: titleOf(title), partOf }, stage);
      return `Card ${id} is in place.`;
    } catch (err) {
      return `That did not work: ${(err as Error).message}.`;
    }
  }

  // ----

  private agentStarted(t: TaskInfo, before: TaskInfo[]): void {
    const { request } = this;
    if (!request) return;
    const current = this.job?.request.team.name === request.team.name && this.job.run.state !== 'done' ? this.job.run : undefined;
    const step = stepOf(t, request.team.steps, current?.at ?? -1, before);
    if (step === undefined) return; // Claude uses agents for small things too
    if (!current) {
      this.forget();
      this.suspend();
      this.create(request.text);
    }
    const job = this.job!;
    if (!job.begun) {
      this.forget();
      this.addCard();
      if (this.plan && !job.run.plan) this.put({ plan: cut(this.plan) });
    }
    job.begun = true;
    const items = itemsOf(t.title, job.run, step);
    this.put({ at: step, state: 'working', agents: [...job.run.agents, { ...agentOf(t), step, ...(items && { items }) }] });
  }

  private agentsChanged(tasks: TaskInfo[]): void {
    const run = this.job?.run;
    if (!run) return;
    const active = run.state === 'working' || run.state === 'waiting' || run.state === 'done';
    const agents = run.agents.map((a) => {
      const t = tasks.find((x) => x.id === a.id && x.startedAt === a.started);
      if (!t) return a;
      // One that had failed can go on under the same ID, and why it failed can be known a little later.
      const isNews = t.status === 'running' ? active && a.status === 'failed' : a.status === 'running' || (a.status === 'failed' && (t.status !== 'failed' || (!!t.failure && !a.failure)));
      return isNews ? { ...agentOf(t), step: a.step, ...(a.items && { items: a.items }) } : a;
    });
    if (agents.some((a, i) => a !== run.agents[i])) this.put({ agents });
  }

  /**
   * The agents of no step are only kept while one of them failed for a known reason and nobody made up for it. Those of
   * another agent count only until that one has finished, or was made up for itself.
   */
  private othersChanged(list: TaskInfo[]): void {
    const run = this.job?.run;
    if (!run || !(run.state === 'working' || run.state === 'waiting' || run.state === 'done')) return;
    const all = list.filter((t) => t.kind === 'agent' && t.startedAt >= this.cameAt);
    const known = new Set(run.agents.map((a) => `${a.id} ${a.started}`));
    const mine = all.filter((t) => !known.has(`${t.id} ${t.startedAt}`));
    const parents = [...new Set(mine.map((t) => t.parent))].filter((parent) => !isSettled(parent, all));
    let lost = parents.flatMap((parent) => notMadeUpFor(mine.filter((t) => t.parent === parent).map(agentOf)));
    // Once it is done, the lead may use agents for something else.
    if (run.state === 'done') lost = lost.filter((a) => run.others?.some((o) => o.id === a.id && o.started === a.started));
    if (JSON.stringify(lost) !== JSON.stringify(run.others ?? [])) this.put({ others: lost.length ? lost : undefined });
  }

  private create(title: string): void {
    const request = this.request!;
    const { team, text } = request;
    const chosen = cardInMessage(text);
    const now = Date.now();
    const run: Run = {
      id: randomUUID(),
      workflow: team.name,
      steps: team.steps,
      ...(team.flow && { flow: team.flow }),
      at: -1,
      state: 'working',
      title: chosen?.title ?? titleOf(title),
      request: text,
      agent: 'claude',
      ...this.host.lead?.(),
      folder: this.host.folder(),
      agents: [],
      started: now,
      updated: now,
      ...(this.early && { usage: this.early }),
      ...(this.earlyPartial && { usagePartial: true }),
    };
    this.early = undefined;
    this.earlyPartial = false;
    this.job = { run, request, begun: false };
    this.addCard();
    this.put({});
    this.host.hooks?.prepare(this.job.run);
  }

  private addCard(): void {
    const { run, request } = this.job!;
    if (request.team.offBoard || request.carded) return;
    request.carded = true;
    const chosen = cardInMessage(request.text);
    this.write((board) => {
      let id = chosen?.id;
      if (id && board.has(id)) board.updateWork(id, { work: workOf(run) }, 'progress');
      else {
        id = board.addWork({ title: run.title, description: request.text, work: workOf(run) }, 'progress');
        this.host.info(`On the board: ${run.title}`);
      }
      this.job!.run = { ...this.job!.run, card: id };
    });
  }

  /** Unless the card was there before, with a title of its own. */
  private retitle(title: string): void {
    const { run, request } = this.job!;
    if (!cardInMessage(request.text)) {
      this.put({ title: titleOf(title) });
      if (run.card) this.write((board) => board.updateWork(run.card!, { title: titleOf(title) }));
    }
    this.addCard();
    this.put({});
  }

  /** Claude stopped working: is it done, or the user's turn? `waited`: it had the time to go on after its agents were stopped. */
  private settle(stopped = false, waited = false): void {
    const run = this.job?.run;
    if (this.busy || this.running.length || run?.state !== 'working') return;
    const halt = this.trouble || stopped ? undefined : this.halted(run);
    if (halt?.failure && !waited) {
      // The news about its agents may still be on the way to the lead, which can start them again. A run in the
      // background is closed once it has failed, and at a limit an answer can take long to begin.
      clearTimeout(this.timer);
      const ms = 10 * this.pause;
      this.timer = setTimeout(() => this.settle(false, true), ms);
      this.put({ failsAt: Date.now() + ms });
      return;
    }
    if (!halt && !stopped && !this.trouble) this.lookForHooks(true);
    // It goes on once the lead knows what came out.
    if (this.host.hooks?.open) return;
    const problem = halt?.failure ? halt.problem : this.trouble?.problem;
    const failure = halt?.failure ?? this.trouble?.failure;
    // Not every agent has a way to ask in the middle of its turn. About a clash, only the user may know the answer.
    const isLast = run.next ? !/[?？][\s*_`)"”’」]*$/.test(this.said) : canBeOver(run);
    this.put({
      // Only the lead can say that a step is done whose agents were stopped.
      state: failure ? 'failed' : stopped ? 'suspended' : isLast && !halt ? 'done' : 'waiting',
      ...(problem && { problem }),
      ...(failure && { failure }),
      ...(this.said.trim() && !stopped && { summary: cut(this.said) }),
    });
    // The lead's own error is in the chat already. What stopped its agents is not, and its words may not say it.
    if (halt?.failure) this.host.info(`${run.workflow} stopped: ${halt.problem}. You can resume it under Runs.`);
    else if (halt?.edited) this.host.info(`${run.workflow} waits for you: ${halt.problem}. Files were changed after that, so look whether that work is done.`);
  }

  /**
   * The lead ended its turn, but the agents of the step it is at were stopped by a usage limit or the like, and none has
   * finished since. The run can't be done then, whatever the lead made of it. It fails, so that the user can resume it
   * later. But it waits for the user if they have let it go on after that, as they know of it, or if files were changed
   * after that (`edited`), as the lead may have done the work itself.
   */
  private halted(run: Run): { problem: string; failure?: Failure; edited?: boolean } | undefined {
    const lost = lostAgents(run);
    if (!cameToAHalt(run, run.at, lost)) return undefined;
    const here = lost.filter((a) => a.step === run.at);
    const since = here.filter((a) => (a.ended ?? Infinity) >= this.wentOn);
    const problem = `${lostText(since.length ? since : here)}, so ${hasNoResult(run, run.at, here) ? `step ${run.at + 1} has no result` : `part of step ${run.at + 1} is missing`}`;
    if (!cameToAHalt(run, run.at, since)) return { problem };
    if (since.every((a) => a.ended !== undefined && a.ended < this.editedAt)) return { problem, edited: true };
    return { problem, failure: failureOfLost(since) };
  }

  /** Something else takes its place in the conversation. */
  private suspend(): void {
    // It would have failed in a moment, and then the user hears why.
    if (this.job?.run.failsAt !== undefined) this.settle(false, true);
    const state = this.job?.run.state;
    if (state !== 'working' && state !== 'waiting') return;
    this.host.hooks?.stop();
    this.stopAs('suspended');
  }

  private stopAs(state: 'suspended' | 'aborted'): void {
    const now = Date.now();
    const agents = this.job?.run.agents ?? [];
    this.put({ state, agents: agents.map((a) => (a.status === 'running' ? { ...a, status: 'stopped', ended: now } : a)) });
  }

  private put(change: Partial<Run>): void {
    const { job } = this;
    if (!job) return;
    const before = job.run;
    const now = Date.now();
    const state = change.state ?? before.state;
    const ended = state === 'done' || state === 'aborted' || state === 'failed' ? (before.ended ?? now) : undefined;
    const run: Run = {
      ...before,
      ...change,
      updated: now,
      ended,
      session: this.host.lead?.().session ?? before.session,
      // A failure and a wait for a limit mean something only in their own states.
      failure: state === 'failed' ? (change.failure ?? before.failure) : undefined,
      limitUntil: state === 'working' || state === 'waiting' ? (change.limitUntil ?? before.limitUntil) : undefined,
      ...(state === 'working' && before.cut && { cut: undefined }),
      failsAt: state !== 'working' ? undefined : 'failsAt' in change ? change.failsAt : before.failsAt,
      nothingMissing: state === 'done' ? ('nothingMissing' in change ? change.nothingMissing : before.nothingMissing) : undefined,
    };
    if (run.flow && run.at >= 0 && !run.seen?.includes(run.at)) run.seen = [...(run.seen ?? []), run.at];
    Object.assign(run, pauses(before, run, now));
    job.run = run;
    const work = workOf(run);
    if (run.card && JSON.stringify(work) !== JSON.stringify(workOf(before))) {
      // Only then, so a card that the user moved stays there.
      const moved = run.state !== before.state;
      this.write((board) => board.updateWork(run.card!, { work }, moved ? ON_CARD[run.state].stage : undefined));
    }
    this.host.save?.(job.run, before.state);
    if (run.state === 'working') this.lookBefore(run);
    else if (run.state !== before.state) this.compare(run);
  }

  private lookBefore(run: Run): void {
    const { changes } = this.host;
    if (!changes || this.before?.id === run.id) return;
    // It is still there if the window was closed in the middle of the work.
    const before = { id: run.id, since: run.since ? Promise.resolve(run.since) : changes.before(run.cwd ?? run.folder).catch(() => undefined) };
    this.before = before;
    if (!run.since) void before.since.then((since) => since && this.before === before && this.job?.run.id === run.id && this.put({ since }));
    // One with a copy has it already, from when the copy was made.
    if (run.from || run.copy || this.resumed === run.id) return;
    void changes
      .place?.(run.cwd ?? run.folder)
      .then((from) => from && this.job?.run.id === run.id && this.put({ from }))
      .catch(() => {}); // it is only for the user to see
  }

  /** Finds out what changed. That takes a moment, and by then something else may be going on here. */
  private compare(run: Run): void {
    const { before, host } = this;
    if (!host.changes || before?.id !== run.id) return;
    const over = run.state !== 'waiting' && !(run.state === 'done' && this.busy);
    if (over) this.before = undefined;
    const folder = run.cwd ?? run.folder;
    this.comparing = this.comparing
      .then(async () => {
        const since = await before.since;
        const found = since && (await host.changes!.since(folder, since));
        if (!found) return;
        const now = this.job?.run.id === run.id ? this.job.run : undefined;
        const change = { files: mergeFiles(folder, (now ?? run).files, found), allFiles: true, ...(over && { since: undefined }) };
        if (now) this.put(change);
        else host.late?.(run.id, change);
      })
      .catch(() => {}); // the edit tools have said what they changed
  }

  /** The user may have deleted the card or broken the file. The work goes on without the board. */
  private write(change: (board: LocalBoard) => void): void {
    const board = this.host.board();
    if (!board) return;
    try {
      change(board);
      this.problem = '';
    } catch (err) {
      const problem = (err as Error).message;
      // Deleted on purpose, so it isn't made again.
      if (this.job) this.job.run = { ...this.job.run, card: undefined };
      if (problem !== this.problem) this.host.info(`The board does not follow this work: ${problem}.`);
      this.problem = problem;
    }
  }
}

const workOf = ({ workflow, steps, at, state, plan, summary, files }: Run): Work => ({
  workflow,
  steps: steps.map((s) => s.title),
  at,
  state: ON_CARD[state].state,
  plan,
  summary,
  files: files
    ?.filter((f) => !f.gone)
    .slice(0, MAX_ON_CARD)
    .map(({ path: name, made }) => ({ path: name, made })),
});

const agentOf = (t: TaskInfo): RunAgent => ({
  id: t.id,
  name: t.agentType ?? '',
  by: t.by,
  title: t.title,
  status: t.status,
  started: t.startedAt,
  ended: t.endedAt,
  report: t.report && cut(t.report),
  ...(t.tokens !== undefined && { tokens: t.tokens }),
  ...(t.status === 'failed' && t.failure && { failure: t.failure }),
});

const STILL_RUNS = 'The commands after a step still run. End your turn now: their result comes as the next message, and says how to go on. Then finish the card again.';

/** In the answer to a lead that finishes the card while work is missing. */
export const STILL_MISSING = 'no other agent has done their work';

/** Whether what the agents of this one left no longer counts: it has finished, its own failure says it all, or another one did its work. */
function isSettled(id: string | undefined, all: TaskInfo[]): boolean {
  const t = all.filter((x) => x.id === id).at(-1);
  if (!t) return false;
  if (t.status === 'completed' || t.failure) return true;
  if (t.status !== 'running') {
    const beside = all.filter((x) => x.parent === t.parent).map((x) => (x === t ? { ...agentOf(x), status: 'failed' as const, failure: { kind: 'other' as const } } : agentOf(x)));
    if (!notMadeUpFor(beside).some((a) => a.id === t.id)) return true;
  }
  return isSettled(t.parent, all);
}

const MAX_TITLES = 5;
const titlesOf = (agents: RunAgent[]) =>
  agents
    .slice(0, MAX_TITLES)
    .map((a) => JSON.stringify(titleOf(a.title)))
    .join(', ') + (agents.length > MAX_TITLES ? ` and ${agents.length - MAX_TITLES} more` : '');

/** It was stopped and can go on, or hasn't begun. */
const isStopped = (r: Run) => r.state === 'suspended' || r.state === 'failed' || r.state === 'queued';

/** It doesn't work at `now`: it is stopped, or waits for a usage limit to reset. */
const isPaused = (r: Run, now: number) => isStopped(r) || (r.limitUntil !== undefined && now < r.limitUntil);

/**
 * How long the run has been paused, when a pause begins or ends. A wait for a limit ends when the limit resets, however
 * late this hears of it. One that was stopped elsewhere was last saved when it stopped.
 */
function pauses(before: Run, run: Run, now: number): Pick<Run, 'paused' | 'pausedSince'> {
  const since = before.pausedSince ?? (isStopped(before) ? before.updated : undefined);
  if (isPaused(run, now)) return { paused: before.paused, pausedSince: since ?? now };
  const until = isStopped(before) || before.limitUntil === undefined ? now : Math.min(now, before.limitUntil);
  const paused = (before.paused ?? 0) + (since === undefined ? 0 : Math.max(0, until - since));
  return { paused: paused || undefined, pausedSince: undefined };
}

const NO_CARD = 'This work is not on the board. Go on without it.';

/** Which step an agent belongs to; undefined if it isn't one of the workflow's. */
function stepOf(t: TaskInfo, steps: RunStep[], at: number, running: TaskInfo[]): number | undefined {
  // The lead is told to put the number in front.
  const named = Number(/^step (\d+)\b/i.exec(t.title)?.[1]) - 1;
  if (steps[named]) return named;
  const has = (s: RunStep | undefined, agent = '') => !!s?.agents.some((a) => short(a) === short(agent));
  const fits = steps.flatMap((s, i) => (has(s, t.agentType) ? [i] : []));
  if (!fits.length) return undefined;
  // Several at once, or the next step, or back to an earlier one.
  if (fits.includes(at) && running.some((r) => has(steps[at], r.agentType))) return at;
  return fits.find((i) => i > at) ?? fits.at(-1);
}

const GO_ON = new Set('yes yeah yep ok okay sure please go ahead on do it that looks sounds good great fine perfect continue proceed start the plan is approved let s'.split(' '));
/** Nothing but agreement: "Okay, go ahead." */
const saysGoOn = (text: string) => /^(?:好|好的|可以|行|开始|开始吧|继续)[。！!.]?$/.test(text.trim()) || (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? ['']).every((w) => GO_ON.has(w));

/** Copilot has an `explore` where Claude Code has an `Explore`. */
const short = (agent: string) => agent.split(':').at(-1)!.toLowerCase();

export function titleOf(text: string): string {
  const line =
    text
      .replace(/^\/\S+\s+/, '')
      .replace(/\s+/g, ' ')
      .trim() || 'Untitled';
  return line.length <= 80 ? line : `${line.slice(0, 80).replace(/\s+\S*$/, '')}…`;
}

const cut = (text: string) => (text.trim().length > MAX_SUMMARY ? `${text.trim().slice(0, MAX_SUMMARY)}…` : text.trim());
