import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import type { AskView } from '@antiphon/shared/agents/common/asks';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { AskedEdit } from '../together/messages';
import { readBranch } from '../branch';
import type { Conversation } from '../conversation';
import type { TaskInfo } from '@antiphon/shared/types';
import { errMessage } from '../util';
import type { Lead } from '../workflows/teamChoice';
import { titleOf } from '../board/workTracker';
import type { ProjectCopy, Run, RunJob, Talk } from '@antiphon/shared/runs/api';
import type { Copies } from './copies';
import { needsHandover } from './handover';
import type { RunStore } from './store';

const MAX_SAID = 1500;
const CHANGED_EVERY_MS = 1000;
/** So many that ended stay in the agent map. */
const MAX_ENDED = 5;
const STAYS: Run['state'][] = ['suspended', 'done', 'failed'];

interface Host {
  folder: string;
  /** The note with which another agent takes over a run. */
  handover?(run: Run): Promise<string>;
  store: RunStore;
  copies: Copies;
  /** Files of the project that a job of a chat also gets, although they are not committed. */
  also?(): string[];
  /** A conversation that nobody talks to, with the permission mode of the chat; one that started by itself may only edit its copy. */
  conversation(cwd: string, run: Run): Conversation;
  /** Who leads it. `auto`: a connector starts it. */
  agent(auto: boolean): AgentId;
  team(workflow: string): Lead | undefined;
  /** So many work at the same time. */
  max(): number;
  changed(): void;
  /** It is done, failed, or waits for the user. */
  news(run: Run): void;
}

interface Job {
  run: Run;
  c?: Conversation;
  /** It is being started, or it works. */
  busy: boolean;
  ask?: AskView;
  /** The last request that the lead or one of its agents made, with what it would do. */
  asked?: AskedEdit;
  said: string;
  tasks: TaskInfo[];
}

/** Runs that work by themselves, each in a conversation of its own. What there is no place for waits in line. */
export class Background {
  private readonly jobs = new Map<string, Job>();
  /** Those that ended lately, the oldest first. */
  private readonly ended = new Map<string, Job>();
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(private readonly host: Host) {}

  has(id: string): boolean {
    return this.jobs.has(id);
  }

  /** What goes on in it now. */
  talk(id: string): Talk | undefined {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    const now = job.tasks.flatMap((t) => (t.kind === 'agent' && t.status === 'running' && t.now ? [`${t.agentType ?? 'Agent'}: ${t.now}`] : []));
    return { ask: job.ask, said: job.said.trim().slice(-MAX_SAID), now };
  }

  /** What the open request of a run would change, if that is an edit. */
  edit(id: string): AskedEdit | undefined {
    const job = this.jobs.get(id);
    return job?.ask && job.asked?.id === job.ask.id ? job.asked : undefined;
  }

  /** For the agent map: what is here now, and what ended lately, unless the user gave it up, deleted it or goes on with it elsewhere. */
  shown(): (Pick<Run, 'id' | 'workflow' | 'title' | 'agent' | 'state'> & { tasks: TaskInfo[] })[] {
    const ended = [...this.ended.values()].reverse().flatMap(({ run, tasks }) => {
      // It can have changed since, also in another window.
      const saved = this.host.store.read(run.id);
      return saved && STAYS.includes(saved.state) ? [{ run: saved, tasks }] : [];
    });
    return [...this.jobs.values(), ...ended].map(({ run, tasks }) => ({
      id: run.id,
      workflow: run.workflow,
      title: run.title,
      agent: run.agent,
      state: run.state,
      // Two conversations can use the same IDs, and the chat has none of their tool calls.
      tasks: tasks.map((t) => ({ ...t, id: `${run.id} ${t.id}`, parent: t.parent && `${run.id} ${t.parent}`, toolId: undefined })),
    }));
  }

  /** Starts it at once, or puts it in line. `agent` leads it, if not the one that usually would. A job that waits for others begins with `begin`. */
  start(workflow: string, request: string, place: 'copy' | 'project', auto = false, agent = this.host.agent(auto), id: string = randomUUID(), job?: RunJob): { inLine: boolean } {
    const team = this.host.team(workflow);
    if (!team) throw new Error(`there is no workflow /${workflow}`);
    const now = Date.now();
    this.add({
      id,
      workflow: `/${workflow}`,
      steps: team.track.steps,
      ...(team.track.flow && { flow: team.track.flow }),
      at: -1,
      state: 'queued',
      title: job?.name ?? titleOf(request),
      request,
      agent,
      folder: this.host.folder,
      background: place,
      agents: [],
      started: now,
      updated: now,
      ...(auto && { auto }),
      ...(job && { job }),
    });
    return { inLine: !this.jobs.get(id)?.busy };
  }

  /** What it waited for is there. */
  begin(id: string): void {
    const job = this.jobs.get(id);
    if (!job?.run.job?.waits) return;
    job.run = { ...job.run, job: { ...job.run.job, waits: undefined }, updated: Date.now() };
    this.host.store.save(job.run);
    this.changed();
    this.next();
  }

  resume(run: Run): void {
    if (this.jobs.has(run.id)) throw new Error('it is still running');
    this.add({ ...run, ...(run.job && { job: { ...run.job, waits: undefined }, cut: undefined }), state: 'queued', problem: undefined, failure: undefined, ended: undefined, updated: Date.now() });
  }

  async say(id: string, text: string): Promise<void> {
    const c = this.conversation(id);
    if (!text.trim()) return;
    await c.sendText(text.trim());
  }

  answer(id: string, ask: number, answer: string | undefined): void {
    const c = this.conversation(id);
    if (this.jobs.get(id)?.ask?.kind === 'question') c.answerQuestion(ask, answer);
    else if (answer === 'yes' || answer === 'always' || answer === 'no') c.answerPermission(ask, answer);
  }

  /** The changes of its copy are in the project now. */
  brought(id: string, copy: ProjectCopy): void {
    const job = this.jobs.get(id);
    if (job) job.run = { ...job.run, copy };
    job?.c?.runBrought(copy);
  }

  async end(id: string, how: 'suspended' | 'aborted'): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) throw new Error('it is not running');
    this.jobs.delete(id); // what it still says doesn't count
    if (job.c?.run) await job.c.endRun(how).catch(() => {});
    job.run = { ...job.run, state: how, updated: Date.now() };
    this.host.store.save(job.run);
    this.close(job);
  }

  /** So that its conversation can be opened in the chat. */
  async release(id: string): Promise<void> {
    if (this.jobs.get(id)?.busy) throw new Error('it is still working. Suspend it first');
    const c = this.jobs.get(id)?.c;
    await this.end(id, 'suspended');
    this.ended.delete(id); // it goes on in the chat
    await c?.detach(); // two programs must not write to the same conversation
  }

  dispose(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const job of this.jobs.values()) {
      if (job.c)
        job.c.dispose(); // suspends it
      else this.host.store.save({ ...job.run, state: 'suspended', ...(job.run.job && { cut: true }) });
    }
    this.jobs.clear();
  }

  // ----

  private add(run: Run): void {
    this.host.store.save(run);
    this.ended.delete(run.id);
    this.jobs.set(run.id, { run, busy: false, said: '', tasks: [] });
    this.changed();
    this.next();
  }

  /** Starts what there is a place for, the oldest first. Only one at a time works in the project's own folder. */
  private next(): void {
    if (this.closed) return;
    const jobs = [...this.jobs.values()];
    let places = this.host.max() - jobs.filter((j) => j.busy).length;
    let folderIsFree = !jobs.some((j) => j.busy && j.run.background === 'project');
    for (const job of jobs) {
      if (places <= 0) return;
      if (job.busy || job.c || job.run.job?.waits || (job.run.background === 'project' && !folderIsFree)) continue;
      places--;
      if (job.run.background === 'project') folderIsFree = false;
      job.busy = true;
      void this.launch(job);
    }
  }

  private async launch(job: Job): Promise<void> {
    const { host } = this;
    const { id } = job.run;
    const isWanted = () => this.jobs.get(id) === job;
    try {
      if (job.run.background === 'copy' && !job.run.copy) {
        // The branch is only for the user to see, so nothing waits for it that can go on.
        const [{ copy, cwd }, branch] = await Promise.all([host.copies.make(host.folder, id, job.run.job && (host.also?.() ?? [])), readBranch(host.folder).catch(() => undefined)]);
        job.run = { ...job.run, copy, cwd, ...(branch && { from: branch.place }) };
        // Also if it was stopped meanwhile, so that the copy can be deleted with it.
        host.store.save(job.run);
      }
      if (!isWanted() || this.closed) return;
      const { run } = job;
      const cwd = run.cwd ?? run.folder;
      if (!fs.existsSync(cwd)) throw new Error(`the folder ${cwd} no longer exists`);
      const c = host.conversation(cwd, run);
      job.c = c;
      this.follow(job, c);
      if (run.session) {
        await c.attachSession(run.session, cwd);
        await c.resumeRun(run);
      } else if ((needsHandover(run) || run.next) && host.handover) {
        await c.takeOverRun(run, await host.handover(run));
      } else {
        const team = host.team(run.workflow.slice(1));
        if (!team) throw new Error(`there is no workflow ${run.workflow} any more`);
        await c.startRun(run, team);
      }
    } catch (err) {
      if (!isWanted()) return;
      const now = Date.now();
      job.run = { ...(job.c?.run ?? job.run), state: 'failed', problem: errMessage(err), failure: { kind: 'other' }, ended: now, updated: now };
      host.store.save(job.run);
      this.jobs.delete(id);
      this.close(job);
      host.news(job.run);
    }
  }

  private follow(job: Job, c: Conversation): void {
    const { id } = job.run;
    const isWanted = () => this.jobs.get(id) === job;
    c.saveRun = (run) => {
      const before = job.run.state;
      job.run = run;
      if (!isWanted() && !this.closed) return;
      this.host.store.save(this.closed && run.job && run.state === 'suspended' ? { ...run, cut: true } : run);
      if (this.closed) return;
      job.busy = run.state === 'working' || c.busy;
      if (run.state === 'waiting' && before !== 'waiting') this.host.news(run);
      this.settle(job);
    };
    c.on('assistantText', (text: string) => (job.said = (job.said + text).slice(-2 * MAX_SAID)));
    c.on('user', () => (job.said = ''));
    c.on('tool', () => {
      job.said = '';
      this.changed();
    });
    c.on('tasks', (tasks: TaskInfo[]) => {
      job.tasks = tasks;
      this.changed();
    });
    // Only to know what an edit would change, for a phone. Nothing here shows the edit or changes it.
    c.reviewer = { open: (ask, tool, input, cwd) => ((job.asked = { id: ask, tool, input, cwd }), false), finish: () => ({}) };
    c.on('ask', (ask: AskView | undefined) => {
      job.ask = ask;
      this.changed();
    });
    // Its state is set before the turn is over.
    c.on('assistantEnd', () => setTimeout(() => this.settle(job)));
    c.on('state', () => this.settle(job));
    // Another window works in its conversation now.
    c.on('lost', () => isWanted() && void this.end(id, 'suspended'));
  }

  /** Makes room once it has ended; one that waits for the user stays, but takes no place. */
  private settle(job: Job): void {
    const { c, run } = job;
    if (this.closed || !c || this.jobs.get(run.id) !== job) return;
    job.busy = run.state === 'working' || c.busy;
    this.changed();
    if (!job.busy && run.state !== 'waiting' && run.state !== 'queued') {
      this.jobs.delete(run.id);
      this.close(job);
      if (run.state === 'done' || run.state === 'failed') this.host.news(run);
    }
    this.next();
  }

  private close(job: Job): void {
    const { c } = job;
    const at = Date.now();
    job.tasks = job.tasks.map((t) => (t.status === 'running' ? { ...t, status: 'stopped', endedAt: at, now: undefined } : t));
    this.ended.set(job.run.id, job);
    for (const id of [...this.ended.keys()].slice(0, -MAX_ENDED)) this.ended.delete(id);
    // Not from inside one of its own events.
    if (c) setTimeout(() => c.dispose());
    this.next();
    this.changed();
  }

  private conversation(id: string): Conversation {
    const c = this.jobs.get(id)?.c;
    if (!c) throw new Error('it is not running in the background here');
    return c;
  }

  /** The page is told at most once a second. */
  private changed(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.host.changed();
    }, CHANGED_EVERY_MS);
  }
}
