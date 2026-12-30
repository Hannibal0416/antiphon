import { randomUUID } from 'node:crypto';
import type { Run, Where } from '@antiphon/shared/runs/api';
import { doneText, lostAgents } from '@antiphon/shared/runs/lost';
import type { Taken } from '../live/claims';
import { errMessage } from '../util';
import type { Answer } from '@antiphon/shared/assistants/api';
import { MaybePosted, type MessengerId } from '@antiphon/shared/messengers/api';
import type { AskPlace, Starter } from '@antiphon/shared/workflows/api';
import { DAY, messengerOf, type AutoStart, type Connector, type ConnectorSettings, type InboxEvent, type InboxView, type Item } from '@antiphon/shared/inbox/api';
import type { Source } from './github';
import { checkSettings, readsOf } from './settings';
import type { InboxStore, Saved } from './store';
import { replyOf, replyQuestion } from './reply';
import { decisionOf, requestOf, triageQuestion, type Ask, type Choice } from './triage';

const MINUTE = 60_000;
const MAX_ATTEMPTS = 3;
const MAX_SEEN = 2000;
/** Of the result of a run in a channel. The rest is under Runs. */
const MAX_RESULT = 6000;
/** Answers of assistants in 24 hours, for each connector. */
const MAX_ANSWERS = 30;
/** A post takes less, so after this it was cut off. */
const SENDING = 2 * MINUTE;

export interface InboxHost {
  store: InboxStore;
  sources: { github: Source<'github'>; channel: Source<MessengerId> };
  workflows(): Choice[];
  /** Asks a cheap model. */
  ask(question: Ask): Promise<unknown>;
  /** `auto`: nobody asked for it, so it gets no more rights than it needs. */
  start(workflow: string, request: string, where: Where, auto?: boolean): Promise<void>;
  /** Whether work can begin in the background: a copy of the project can be made, or none is wanted. */
  canStart(): Promise<boolean>;
  /** One was started without asking. */
  started(event: InboxEvent): void;
  /** The latest first. */
  runs(): Run[];
  repo(): Promise<string>;
  /** Those that can answer questions. */
  assistants(): string[];
  /** Has one look into the project and answer. */
  answer(assistant: string, item: Item): Promise<Answer>;
  /** It remembers this from now on. */
  learn(assistant: string, notes: string[]): void;
  /** Posts an answer to a message, where that one is. */
  post(item: Item, text: string, aloud: boolean): Promise<void>;
  /** The first window that asks may do it: two of them can have this project open. */
  claim?(job: string): boolean;
  /** Undefined if another app that has this project open too starts this work, or did in the last months. */
  take?(work: string): Taken | undefined;
  /** It was taken, but could not be started. */
  giveBack?(work: string): void;
  /** Another project that is open and has a workflow started by this channel. */
  takenBy?(on: MessengerId, channel: string): string | undefined;
  /** The remote chat, where each message is for the user's agent. */
  isRemote?(on: MessengerId, channel: string): boolean;
  changed(): void;
  /** So many are waiting for the user now that weren't before. */
  news(count: number): void;
  now?(): number;
}

/** Brings in work from connectors, keeps it in line, and has triage choose a workflow. The user starts it, or allows a connector to. */
export class Inbox {
  private readonly checking = new Set<string>();
  private sorting: Promise<void> | undefined;
  private drafting: Promise<void> | undefined;
  /** Events the user wants sorted, also if their connector is off. */
  private readonly wanted = new Set<string>();

  constructor(private readonly host: InboxHost) {}

  /** Called every minute. Does what is due. */
  async tick(): Promise<void> {
    const { connectors, paused } = this.host.store.read();
    if (paused) return;
    const due = connectors.filter((c) => c.active && this.now - (c.checked ?? 0) >= c.every * MINUTE);
    await Promise.all(due.map((c) => this.check(c.id)));
    await this.sort();
    // Sorting can take longer than a minute, and then two of these end at once.
    this.drafting ??= this.draftDone().finally(() => (this.drafting = undefined));
    await this.drafting;
  }

  async list(): Promise<InboxView> {
    const { connectors, events, paused } = this.host.store.read();
    const runs = this.host.runs();
    return {
      ...(paused && { paused }),
      connectors: connectors.map(({ seen: _seen, ...c }) => c),
      events: events
        .map((e) => {
          const run = e.request && runs.find((r) => r.request === e.request);
          return run ? { ...e, run: { id: run.id, state: run.state } } : e;
        })
        .sort((a, b) => b.received - a.received || b.at.localeCompare(a.at)),
      workflows: this.host.workflows().map((w) => w.name),
      assistants: this.host.assistants(),
      repo: await this.host.repo(),
    };
  }

  // ---- connectors

  save(p: { id?: string; settings: ConnectorSettings; backlog?: boolean }): void {
    const settings = checkSettings(p.settings);
    const from = `${new Date(this.now).toISOString().slice(0, 19)}Z`; // as GitHub writes it
    let { id } = p;
    if (settings.kind !== 'github' && (settings.workflow || settings.assistant) && this.host.isRemote?.(settings.kind, settings.channel))
      throw new Error('you talk to your agent in this one. Choose another');
    if (settings.kind !== 'github' && settings.workflow) this.assertFree(settings.kind, settings.channel);
    this.change(({ connectors }) => {
      const isWork = (c: ConnectorSettings) => c.kind !== 'github' && !!c.workflow;
      const there = connectors.find((c) => c.id !== p.id && c.active && c.kind !== 'github' && settings.kind === c.kind && c.channel === settings.channel);
      if (there && (isWork(there) || isWork(settings))) throw new Error('this channel already has another job. Choose another one, or delete the connector that reads it');
      const same = connectors.find((c) => c.id !== p.id && readsOf(c) === readsOf(settings));
      if (same) throw new Error('there already is a connector for this');
      const old = connectors.find((c) => c.id === p.id);
      if (p.id && !old) throw new Error('this connector no longer exists');
      if (!old) {
        id = randomUUID();
        connectors.push({ ...settings, id, active: true, from, seen: [], ...(p.backlog && { backlog: true }) });
        return;
      }
      // It reads something else now, so its place there means nothing.
      if (readsOf(old) !== readsOf(settings)) Object.assign(old, { from, cursor: undefined, backlog: undefined, checked: undefined });
      Object.assign(old, { auto: undefined, assistant: undefined, anyone: undefined, workflow: undefined, person: undefined, personName: undefined }, settings, { problem: undefined });
    });
    this.goOn(id!);
  }

  setActive(id: string, active: boolean): void {
    const { connectors } = this.host.store.read();
    const it = connectors.find((c) => c.id === id);
    if (active && it && it.kind !== 'github') {
      const { kind, channel } = it;
      if (this.host.isRemote?.(kind, channel)) throw new Error('you talk to your agent in this chat, and a chat has one job');
      const others = connectors.filter((c) => c.id !== id && c.active && c.kind === kind && c.channel === channel);
      if (it.workflow) this.assertFree(kind, channel);
      if (others.length && [it, ...others].some((c) => c.kind !== 'github' && c.workflow)) throw new Error('this channel has another job now');
    }
    this.changeConnector(id, (c) => {
      c.active = active;
      c.problem = undefined;
    });
    if (active) this.goOn(id);
  }

  /** Each message there would start a workflow in both projects. */
  private assertFree(on: MessengerId, channel: string): void {
    const project = this.host.takenBy?.(on, channel);
    if (project) throw new Error(`this channel starts a workflow in the project ${project} already. Choose another one`);
  }

  /** Those of this project, and whether the user stopped them all. */
  watched(): Pick<Saved, 'connectors' | 'paused'> {
    return this.host.store.read();
  }

  /** Stops them all at once and keeps which ones are active. */
  setPaused(paused: boolean): void {
    this.change((saved) => (saved.paused = paused || undefined));
    if (!paused) void this.checkAll();
  }

  async checkAll(): Promise<void> {
    await Promise.all(
      this.host.store
        .read()
        .connectors.filter((c) => c.active)
        .map((c) => this.check(c.id)),
    );
    await this.sort();
  }

  remove(id: string): void {
    this.change((saved) => {
      saved.connectors = saved.connectors.filter((c) => c.id !== id);
      saved.events = saved.events.filter((e) => e.connector !== id);
    });
  }

  /** Reads what is new. A problem is kept with the connector, and the next check tries again. */
  async check(id: string): Promise<void> {
    const { connectors, paused } = this.host.store.read();
    const c = connectors.find((x) => x.id === id);
    if (paused || !c?.active || this.checking.has(id)) return;
    // Chosen for the remote chat since, maybe in another project. What the user writes there is for their agent, also
    // once the remote chat moves on, so it is passed over and not kept for later.
    if (c.kind !== 'github' && this.host.isRemote?.(c.kind, c.channel)) {
      return this.changeConnector(id, (now) =>
        Object.assign(now, {
          from: `${new Date(this.now).toISOString().slice(0, 19)}Z`,
          cursor: undefined,
          checked: this.now,
          problem: 'You talk to your agent in this chat now, and a chat has one job. Choose another channel here, or delete this.',
        }),
      );
    }
    this.checking.add(id);
    try {
      const result = await (c.kind === 'github' ? this.host.sources.github.check(c) : this.host.sources.channel.check(c)).catch((err: unknown) => errMessage(err));
      this.change(({ connectors, events, paused }) => {
        const now = connectors.find((x) => x.id === id);
        // Switched off, deleted or changed meanwhile: this answer is not wanted any more. The next check reads it again.
        if (paused || !now?.active || now.from !== c.from) return;
        if (now.kind !== 'github' && this.host.isRemote?.(now.kind, now.channel)) return;
        now.checked = this.now;
        now.problem = typeof result === 'string' ? result : undefined;
        if (typeof result === 'string') return;
        now.cursor = result.cursor ?? now.cursor;
        now.backlog = undefined;
        const seen = new Set(now.seen);
        for (const item of result.items) {
          if (seen.has(item.key)) continue;
          seen.add(item.key);
          events.push({ ...item, id: randomUUID(), connector: id, state: 'new', received: this.now, attempts: 0, ...(c.backlog && item.at < c.from && { old: true }) });
        }
        now.seen = [...seen].slice(-MAX_SEEN);
      });
    } finally {
      this.checking.delete(id);
    }
  }

  /** Where the message came from that a run works on, if it started in the channel of its workflow. Its questions and result go there. */
  channelOf(request: string | undefined): AskPlace | undefined {
    if (!request) return undefined;
    const { connectors, events } = this.saved();
    const e = events.find((x) => x.request === request);
    const c = e && connectors.find((x) => x.id === e.connector);
    if (!c || c.kind === 'github' || !c.workflow) return undefined;
    return { on: c.kind, channel: c.channel, name: c.name, person: c.person!, personName: c.personName! };
  }

  /** A channel whose messages start a workflow. A plain message there is new work, never an answer. */
  startsWork(on: MessengerId, channel: string): boolean {
    return this.saved().connectors.some((c) => c.active && c.kind === on && c.channel === channel && !!c.workflow);
  }

  /** For those who only want to know whether something is there. The page says it if the file is damaged; questions of runs go on without it. */
  private saved(): Pick<Saved, 'connectors' | 'events'> {
    try {
      return this.host.store.read();
    } catch {
      return { connectors: [], events: [] };
    }
  }

  /** The channels that start workflows, for the Workflows page. */
  starters(): Starter[] {
    return this.saved().connectors.flatMap((c) => (c.kind !== 'github' && c.workflow ? [{ id: c.id, workflow: c.workflow, on: c.kind, channel: c.channel, name: c.name, active: c.active }] : []));
  }

  /** A workflow has another name now. */
  workflowRenamed(old: string, name: string): void {
    if (!this.host.store.read().connectors.some((c) => c.kind !== 'github' && c.workflow === old)) return;
    this.change(({ connectors }) => {
      for (const c of connectors) if (c.kind !== 'github' && c.workflow === old) c.workflow = name;
    });
  }

  /** An assistant has another name now. */
  renamed(old: string, name: string): void {
    this.change(({ connectors, events }) => {
      for (const c of connectors) if (c.kind !== 'github' && c.assistant === old) c.assistant = name;
      for (const e of events) if (e.reply?.by === old) e.reply.by = name;
    });
  }

  // ---- answers

  /** Suggests an answer to a message, from what its workflow reported. */
  async draft(id: string): Promise<void> {
    const event = this.host.store.read().events.find((e) => e.id === id);
    if (!event) throw new Error(GONE);
    if (!messengerOf(event.kind)) throw new Error(NO_ANSWER);
    if (event.reply?.sent) throw new Error('it was answered already');
    const text = replyOf(await this.host.ask(replyQuestion(event, this.runOf(event)?.summary)));
    // Its assistant didn't write this, so there is nothing for it to remember.
    this.changeEvent(id, (e) => {
      if (!e.reply?.sent && !e.reply?.sending) e.reply = { text };
    });
  }

  /** The user approved this text. It is marked first, so it is never posted twice by itself. */
  async reply(id: string, text: string, remember: string[] = [], aloud = false): Promise<void> {
    if (!text.trim()) throw new Error('write an answer first');
    let event!: InboxEvent;
    this.changeEvent(id, (e) => {
      if (!messengerOf(e.kind)) throw new Error(NO_ANSWER);
      if (e.reply?.sent) throw new Error('it was answered already');
      if (e.reply?.sending && this.now - e.reply.sending < SENDING) throw new Error('it is on its way already');
      // Only what was suggested can be kept: the page may leave some of it out.
      const kept = (e.reply?.remember ?? []).filter((n) => remember.includes(n));
      e.reply = { ...e.reply, text: text.trim(), remember: kept, sending: this.now, dropped: undefined, problem: undefined };
      event = structuredClone(e);
    });
    const { reply } = event;
    try {
      await this.host.post(event, reply!.text, aloud);
    } catch (err) {
      const problem = errMessage(err);
      this.changeEvent(id, (e) => Object.assign(e.reply!, { sending: undefined, problem }));
      throw err;
    }
    this.changeEvent(id, (e) => {
      Object.assign(e.reply!, { sending: undefined, sent: this.now });
      if (e.state !== 'started') e.state = 'replied';
    });
    if (reply!.by && reply!.remember!.length) this.host.learn(reply!.by, reply!.remember!);
  }

  noReply(id: string): void {
    this.changeEvent(id, (e) => {
      if (e.reply?.sent) throw new Error('it was answered already');
      e.reply = { text: '', ...e.reply, dropped: true, problem: undefined };
      if (e.state === 'answer') e.state = 'ignored';
    });
  }

  /** Work that a person asked for in a message is done: an answer is suggested, once. */
  private async draftDone(): Promise<void> {
    const { events, connectors } = this.host.store.read();
    const isWork = (e: InboxEvent) => connectors.some((c) => c.id === e.connector && c.kind !== 'github' && !!c.workflow);
    let news = 0;
    for (const e of events) {
      const run = messengerOf(e.kind) && e.state === 'started' && !e.app && !e.reply ? this.runOf(e) : undefined;
      if (run?.state !== 'done' || (!run.summary && !isWork(e)) || this.now - run.updated > DAY) continue;
      if (isWork(e)) {
        // Its lead may still say that nothing is missing after all.
        if (lostAgents(run).length && this.now - (run.ended ?? 0) < MINUTE) continue;
        // The user waits for it there, and only they started it.
        await this.reply(e.id, `${run.workflow} ${doneText(run)}.\n\n${(run.summary ?? '').slice(0, MAX_RESULT)}`).catch((err) => {
          if (err instanceof MaybePosted) news++;
          // The Mac may be offline for a moment, so it is tried again at the next check.
          else this.changeEvent(e.id, (now) => delete now.reply);
        });
        continue;
      }
      try {
        await this.draft(e.id);
      } catch (err) {
        // The user can still write it, or have it tried again.
        this.change((saved) => {
          const now = saved.events.find((x) => x.id === e.id);
          if (now && !now.reply) now.reply = { text: '', problem: `No answer could be suggested: ${errMessage(err)}` };
        });
      }
      news++;
    }
    if (news) this.host.news(news);
  }

  private runOf(e: InboxEvent): Run | undefined {
    return e.request ? this.host.runs().find((r) => r.request === e.request) : undefined;
  }

  // ---- events

  async start(id: string, workflow: string, where: Where): Promise<void> {
    const event = this.host.store.read().events.find((e) => e.id === id);
    if (!event) throw new Error(GONE);
    if (event.state === 'started') throw new Error('it was started already. You find it under Runs');
    if (!this.host.workflows().some((w) => w.name === workflow)) throw new Error('choose a workflow first');
    const request = requestOf(event);
    await this.host.start(workflow, request, where);
    this.changeEvent(id, (e) => Object.assign(e, { state: 'started', workflow, request }));
  }

  ignore(id: string): void {
    this.changeEvent(id, (e) => {
      if (e.state === 'started') return;
      e.state = 'ignored';
      if (e.reply && !e.reply.sent) e.reply.dropped = true;
    });
  }

  sortAgain(id: string): void {
    this.changeEvent(id, (e) => {
      if (e.state === 'started') throw new Error('it was started already. You find it under Runs');
      Object.assign(e, { state: 'new', attempts: 0, retryAt: undefined, problem: undefined, reason: undefined, workflow: undefined, held: undefined, reply: undefined });
    });
    this.wanted.add(id);
    void this.sort();
  }

  delete(ids: string[]): void {
    this.change((saved) => (saved.events = saved.events.filter((e) => !ids.includes(e.id))));
  }

  /** Has triage look at what is new, one after the other. */
  sort(): Promise<void> {
    this.sorting ??= this.sortAll().finally(() => (this.sorting = undefined));
    return this.sorting;
  }

  private async sortAll(): Promise<void> {
    let news = 0;
    for (let e = this.next(); e; e = this.next()) {
      const { id } = e;
      const workflows = this.host.workflows();
      try {
        const c = this.host.store.read().connectors.find((x) => x.id === e.connector);
        if (c && c.kind !== 'github' && c.workflow) {
          if (!(await this.work(e, c.workflow))) news++;
          this.wanted.delete(id);
          continue;
        }
        if (c && c.kind !== 'github' && c.assistant) {
          await this.answer(e, c.assistant);
          news++;
          this.wanted.delete(id);
          continue;
        }
        const decision = workflows.length
          ? decisionOf(await this.host.ask(triageQuestion(e, workflows)), workflows)
          : { state: 'ask' as const, reason: 'There is no workflow yet. Make one on the Workflows page.' };
        // The user may have dealt with it meanwhile.
        this.changeNew(id, (now) => Object.assign(now, decision, { problem: undefined }));
        const byItself = decision.state === 'ready' && !this.wanted.has(id) && (await this.startByItself(id));
        if (decision.state !== 'ignored' && !byItself) news++;
        this.wanted.delete(id);
      } catch (err) {
        this.changeNew(id, (now) => {
          now.attempts++;
          now.problem = errMessage(err);
          now.retryAt = this.now + now.attempts * MINUTE;
          if (now.attempts >= MAX_ATTEMPTS) now.state = 'failed';
        });
        break; // most likely the next one fails too, such as without a connection
      }
    }
    if (news) this.host.news(news);
  }

  /** Starts the workflow of the channel on what the user wrote there, and says so there. False if it waits for the user in VS Code. */
  private async work(e: InboxEvent, workflow: string): Promise<boolean> {
    const { id, kind, key } = e;
    // Marked first, so whatever goes wrong then, it is never started twice.
    const request = `${e.text.trim()}\n\n(The user wrote this in a chat app, ${e.what}, ${e.at}.)`;
    const problem = !e.text.trim()
      ? 'There is no text in it, such as only a picture, or a voice message that could not be understood.'
      : !this.host.workflows().some((w) => w.name === workflow)
        ? `There is no workflow /${workflow} any more.`
        : !(await this.host.canStart().catch(() => false))
          ? 'No copy of the project can be made. That needs a git repository with a commit.'
          : undefined;
    const tell = (text: string) => this.host.post(e, text, false).catch(() => {});
    if (problem) {
      this.changeNew(id, (now) => Object.assign(now, { state: 'ask', reason: problem, problem: undefined }));
      await tell(`This could not start: ${problem}`);
      return false;
    }
    // The user may have it tried again here.
    const job = `work-${kind}-${key}-${workflow}`;
    // The first is also seen by a window that still runs an older version. The second is remembered for months, for an app that was closed.
    if (!this.wanted.has(id) && ((this.host.claim && !this.host.claim(job)) || (this.host.take && !this.host.take(job)))) {
      this.changeNew(id, (now) => Object.assign(now, { state: 'ignored', reason: ELSEWHERE }));
      return true;
    }
    this.changeNew(id, (now) => Object.assign(now, { state: 'started', workflow, request, problem: undefined }));
    try {
      await this.host.start(workflow, request, 'copy');
    } catch (err) {
      const why = errMessage(err);
      this.changeEvent(id, (now) => Object.assign(now, { state: 'ask', request: undefined, reason: `It could not start: ${why}` }));
      await tell(`This could not start: ${why}`);
      return false;
    }
    await tell(`/${workflow} works on it now. I ask here if something is unclear, and post the result.`);
    return true;
  }

  /** Has an assistant write an answer, if this person may ask it. */
  private async answer(e: InboxEvent, assistant: string): Promise<void> {
    const { id } = e;
    const wanted = this.wanted.has(id);
    let held: string | undefined;
    this.change(({ connectors }) => {
      const c = connectors.find((x) => x.id === e.connector)!;
      const recent = (c.starts ?? []).filter((at) => this.now - at < DAY);
      if (!this.host.assistants().includes(assistant)) held = `There is no assistant called ${assistant} any more. Choose another one for this connector.`;
      else if (!wanted && e.kind !== 'github' && !e.text.trim()) held = 'There is no text in it, such as only a picture, or a voice message that could not be understood.';
      // Two apps could go on answering each other.
      else if (!wanted && !e.trusted && (e.app || !(c.kind !== 'github' && c.anyone)))
        held = `${e.author} is not known to be on your team, so ${assistant} did not look at it. It does if you press Let ${assistant} Answer.`;
      else if (!wanted && recent.length >= MAX_ANSWERS) held = `${assistant} has answered ${MAX_ANSWERS} questions from here in 24 hours, which is the limit.`;
      if (!held) c.starts = [...recent, this.now];
    });
    if (held) return this.changeNew(id, (now) => Object.assign(now, { state: 'ask', reason: held, problem: undefined }));
    const { text, remember } = await this.host.answer(assistant, e);
    this.changeNew(id, (now) => Object.assign(now, { state: 'answer', reply: { text, by: assistant, remember }, problem: undefined }));
  }

  /** Starts it without asking, if its connector may. Otherwise it says why not and waits for the user. */
  private async startByItself(id: string): Promise<boolean> {
    const canStart = await this.host.canStart().catch(() => false);
    let event: InboxEvent | undefined;
    let elsewhere = false;
    let work = '';
    let taken: Taken | undefined = 'new';
    // Marked as started first: whatever goes wrong then, it is never started twice.
    this.change(({ connectors, events, paused }) => {
      const e = events.find((x) => x.id === id && x.state === 'ready');
      const c = connectors.find((x) => x.id === e?.connector);
      if (!e || !c?.active || !c.auto) return;
      if (paused) return void (e.held = 'The connectors were paused.');
      const recent = (c.starts ?? []).filter((at) => this.now - at < DAY);
      e.held = whyNot(e, c.auto, recent.length, canStart);
      if (e.held) return;
      // VS Code and the app can both have this project open, each with an inbox of its own. The workflow isn't in the name, as they may have chosen different ones.
      // Two connectors of one app may start different ones for the same issue, so what they read is in it.
      work = `${readsOf(c)} ${e.key}`;
      try {
        if (this.host.take) taken = this.host.take(work);
      } catch (err) {
        return void (e.held = `It could not start: ${errMessage(err)}`);
      }
      if (!taken) return void (elsewhere = !!Object.assign(e, { state: 'ignored', reason: ELSEWHERE }));
      c.starts = [...recent, this.now];
      Object.assign(e, { state: 'started', auto: true, request: requestOf(e, true) });
      event = e;
    });
    if (elsewhere) return true;
    if (!event) return false;
    try {
      await this.host.start(event.workflow!, event.request!, 'copy', true);
    } catch (err) {
      this.change(({ events }) => {
        const e = events.find((x) => x.id === id);
        if (e) Object.assign(e, { state: 'ready', auto: undefined, request: undefined, held: `It could not start: ${errMessage(err)}` });
      });
      if (taken === 'new') this.host.giveBack?.(work);
      return false;
    }
    this.host.started(event);
    return true;
  }

  /** The oldest that is due. */
  private next(): InboxEvent | undefined {
    const { connectors, events, paused } = this.host.store.read();
    const active = new Set(connectors.flatMap((c) => (c.active && !paused ? [c.id] : [])));
    return events.find((e) => e.state === 'new' && (e.retryAt ?? 0) <= this.now && (active.has(e.connector) || this.wanted.has(e.id)));
  }

  private goOn(id: string): void {
    void this.check(id).then(() => this.sort());
  }

  private get now(): number {
    return this.host.now?.() ?? Date.now();
  }

  private change(edit: Parameters<InboxStore['change']>[0]): void {
    this.host.store.change(edit);
    this.host.changed();
  }

  private changeConnector(id: string, edit: (c: Connector) => void): void {
    this.change(({ connectors }) => {
      const c = connectors.find((x) => x.id === id);
      if (!c) throw new Error('this connector no longer exists');
      edit(c);
    });
  }

  private changeEvent(id: string, edit: (e: InboxEvent) => void): void {
    this.change(({ events }) => {
      const e = events.find((x) => x.id === id);
      if (!e) throw new Error(GONE);
      edit(e);
    });
  }

  private changeNew(id: string, edit: (e: InboxEvent) => void): void {
    this.change(({ events }) => {
      const e = events.find((x) => x.id === id && x.state === 'new');
      if (e) edit(e);
    });
  }
}

function whyNot(e: InboxEvent, auto: AutoStart, recent: number, canStart: boolean): string | undefined {
  if (!auto.workflows.includes(e.workflow!)) return `/${e.workflow} may not start by itself.`;
  if (e.old) return 'It was there before the connector.';
  if (auto.from === 'team' && !e.trusted) return `${e.author} is not known to be on your team.`;
  if (recent >= auto.limit) return `The limit of ${auto.limit} in 24 hours is reached.`;
  return canStart ? undefined : 'No copy of the project can be made. That needs a git repository with a commit.';
}

const ELSEWHERE = 'Another window with this project took it.';
const GONE = 'it is no longer in the inbox';
const NO_ANSWER = 'only messages from Slack, Discord or Telegram can be answered here';
