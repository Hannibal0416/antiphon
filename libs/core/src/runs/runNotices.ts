import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Failure, ListedRun, Run, RunAgent } from '@antiphon/shared/runs/api';
import { normalize } from '@antiphon/shared/agents/common/asks';
import { MaybePosted, MESSENGERS, MIN_TAG, type Messenger, type MessengerId, type Reply } from '@antiphon/shared/messengers/api';
import { appName } from '../host';
import { errMessage } from '../util';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import { HELPER_AGENTS } from '@antiphon/shared/agents/common/abilities';
import { CONFIRMS, DENIES } from './spokenAnswer';
import { continueWith } from './models';
import type { LiveAsk } from '../live/registry';
import { failureOfLost, hasNoResult, lostAgents, lostText, NOT_DONE_SINCE, WHY } from '@antiphon/shared/runs/lost';
import { labelOf, shortId, span } from '@antiphon/shared/runs/status';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** A post that failed for another reason is tried again after this. */
const RETRY_MS = 30_000;
/** The replies to a question are read on every tick for this long after it, as people answer quickly then. */
const FAST_LOOK_MS = 10 * MINUTE_MS;
/** After that the replies are read at most this often, so that the messenger is not asked on each tick. */
const SLOW_LOOK_MS = 29_000;
/** While a run goes on, agents that are stopped in this time after the first ones are part of the same message. */
const HOUR_MS = 60 * MINUTE_MS;
/** Several agents that wait for the same limit each give a slightly different time. */
const SAME_WAIT_MS = 5 * MINUTE_MS;
/** A run that is about to fail has failed at the latest this long after the time it was to. */
const LATE_MS = 10_000;
/** A run that fails at a limit again so soon after it went on by itself got nowhere. */
const NOWHERE_MS = 10 * MINUTE_MS;
/** So long the Mac may be kept awake for a limit: the usual ones reset every five hours. Nobody wants that for one of a week. */
export const SOON_MS = 6 * HOUR_MS;
/** After a longer wait than a week, as for a limit of a month, the project has moved on, so the user is asked. */
const MAX_WAIT_MS = 8 * DAY_MS;
/** After so many of those in a row the user is asked, as the reset times can't be right, or another limit holds it up. */
const MAX_NOWHERE = 3;
/** An owner file that cannot be read is kept this long, as another window may still be writing it. */
const WRITING_MS = 10_000;

const REASONS: Record<Failure['kind'], string> = {
  limit: 'It failed: the token limit is reached (429).',
  signIn: 'It failed: the agent is not signed in.',
  billing: 'It failed: there is a problem with the billing of the account.',
  server: "It failed: the agent's service is overloaded or has a problem.",
  other: 'It failed with an error.',
};

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const dealt = () => `This no longer waits for you. It was answered or stopped in ${appName()}.`;
const BUSY = 'The chat is busy. It goes on as soon as the chat is free.';
const notContinued = () => `It could not be continued. Open Runs in ${appName()}.`;
const noAnswer = () => `No answer, so it stays stopped. Resume it under Runs in ${appName()}.`;
const continuing = () => `Continuing. It goes on in ${appName()}.`;
const goesOn = () => `The token limit has reset, so it goes on in ${appName()}.`;
const continuingWith = (label: string) => `Continuing with ${label}. It goes on in ${appName()}.`;
const stays = () => `OK, it stays stopped. You can resume it under Runs in ${appName()}.`;
const ASK_AGAIN = 'Reply yes to continue it, or no to leave it.';
const OR_NO = 'Reply no to leave it stopped.';
const NOT_HEARD = 'I could not understand that. Say it again, or write it.';
const heard = (text: string) => `I heard: “${text}”. Is that right?`;

/** What is kept per run that failed, waits or is done, so that nothing is said twice. */
export interface Notice {
  /** The failure it is about: `run.ended`. */
  ended?: number;
  place?: AskPlace;
  /** The message with the failure; the question goes there. */
  thread?: string;
  /** Dealt with: posted, not wanted, or given up. */
  told?: boolean;
  /** When the question was first asked (ms). */
  asked?: number;
  /** The message with the question; its replies are read after it. */
  after?: string;
  /** The question may be posted already, without its id known, so it is not posted again. */
  silent?: boolean;
  /** What was heard of a voice reply, and waits for a yes. */
  heard?: string;
  /** The answer that was yes, and how it came. */
  yes?: 'reply' | 'button';
  /** That yes asked for another model of the same agent: its value, and its name to tell. */
  /** `agent`: another agent takes over, for this run only, from a handover note. */
  model?: { value: string; label: string; agent?: AgentId };
  /**
   * Before a limit resets, or for one with no reset time, the user can already continue with another model.
   * Replies to the failure count after this message; missing = after the failure itself.
   */
  early?: string;
  /** A post before the reset may have arrived without its id known, so nothing more is read before the reset. */
  deaf?: boolean;
  /** When the run last went on by itself after a limit, and how often in a row that got nowhere. */
  auto?: { at: number; nowhere: number };
  /** When the limits reset (ms), looked up as the failure didn't say it for all of them. Null = not known for one of them. */
  resetsAt?: number | null;
  /** Nothing more is asked or done for it. */
  over?: boolean;
  /** The `limitUntil` of the last wait that was posted (ms). */
  waited?: number;
  /** When it was last told that agents were stopped while the run went on, and until when that covers more of them. */
  lost?: Partial<Record<Failure['kind'], { at: number; until: number }>>;
  /** The end of the run (`run.ended`) that was told as done, or needn't be. */
  done?: number;
  /** What was shown in VS Code last. The post in the channel may still be tried again then, also after a reload. */
  alerted?: string;
}

interface Owner {
  pid: number;
  id: string;
}

/**
 * Tells the messenger channel of a workflow that its run is completed or why it failed, and that a wait for a usage limit goes on by itself.
 * A run that failed at a limit is resumed once that has reset, or the user is asked, as they prefer.
 * Every window of the project ticks this, so a notice is held by one window at a time, the one whose owner file is there.
 */
export class RunNotices {
  /** Two windows in one process have the same pid, so the owner is told apart by this id. */
  private readonly id = randomUUID();
  /** The runs whose notice this window holds. */
  private readonly mine = new Set<string>();
  private since?: number;
  /** A tick that is still running is not started again. */
  private busy = false;
  private gone = false;
  /** Kept here, not in the notice, so that a restart tries at once. */
  private readonly retryAt = new Map<string, number>();
  /** When the replies to a question were last read, by run. Not kept in the notice: a restart reads at once. */
  private readonly looked = new Map<string, number>();
  /** A problem is told once for each run and text. */
  private readonly reported = new Set<string>();
  /** The questions this window has put to VS Code, by run and failure. A restart asks again, so this is not kept in the notice. */
  private readonly asking = new Set<string>();
  /** Ticks and answers run one after the other, so an answer never acts on a notice that a tick is changing. */
  private chain: Promise<void> = Promise.resolve();
  /** Answers that are not finished. Their notice is held until they are, as another window would take it and act again. */
  private answering = 0;

  constructor(
    private readonly host: {
      dir: string;
      runs(): ListedRun[];
      isInChat(id: string): boolean;
      chatBusy(run: Run): boolean;
      place(workflow: string, request?: string): AskPlace | undefined;
      messenger(id: MessengerId): Promise<Pick<Messenger, 'post' | 'replyBy'>>;
      ask(text: string): Promise<boolean | undefined>;
      /** Whether a run goes on by itself once its limit has reset. Without this, the user is asked. */
      goesOnAlone?(): boolean;
      /** When the limit that stopped this agent resets (ms), from the limits of its plan. Undefined if they don't say. */
      resetOf?(agent: AgentId): Promise<number | undefined>;
      /** `model`: another model of the run's agent, for this run only. */
      resume(id: string, model?: string, agent?: AgentId): Promise<void>;
      /** The model of the run's agent that the user named, and the names of those it has. Without this, no model can be named. */
      model?(run: Run, word: string): Promise<{ found?: { value: string; label: string; agent?: AgentId }; known: string[] }>;
      /** The agents the user is signed in to besides the run's own, such as "codex", which may take over. */
      otherAgents?(run: Run): string[];
      tell(text: string): void;
      /** News about a run that the user should look at, in VS Code. */
      alert?(text: string): void;
      /** Whether the result of the run goes to the chat it was started from anyway, with what is missing. */
      answered?(run: Run): boolean;
      /** Whether the user leads it from that same chat, and so has read there what its lead said. That may not name what is missing. */
      heard?(run: Run): boolean;
      problem(text: string): void;
      now?(): number;
    },
  ) {}

  /** An agent that could take over, to name in the hint, if the user is signed in to one. */
  private other(run: Run): string | undefined {
    return this.host.otherAgents?.(run)[0];
  }

  /**
   * The notices of this window that wait for a reply, for the live registry and the questions of runs: a plain "yes"
   * must not answer another run's question while a notice waits for one in the same chat.
   */
  listening(): LiveAsk[] {
    const runs = new Map(this.host.runs().map((r) => [r.id, r]));
    return [...this.mine].flatMap((id) => {
      const n = this.read(id);
      const run = runs.get(id);
      if (!run || !n.place || n.thread === undefined || n.yes !== undefined || n.over) return [];
      const listens = (n.after !== undefined && !n.silent) || (n.after === undefined && !n.deaf && run.failure?.kind === 'limit');
      return listens ? [{ on: n.place.on, channel: n.place.channel, label: labelOf(run.workflow, run), tag: shortId(id), ts: n.after ?? n.early ?? n.thread }] : [];
    });
  }

  /** Whether a run that failed at a limit goes on by itself in this window soon, so that the Mac has to be awake then. */
  goesOnSoon(runs = this.host.runs()): boolean {
    return runs.some((run) => {
      const { id, ended } = run;
      if (!this.mine.has(id) || run.state !== 'failed' || !run.failure || ended === undefined) return false;
      const notice = this.read(id);
      if (notice.ended !== ended || notice.over) return false;
      const failure = withReset(run.failure, ended, notice);
      return this.goesOnAlone(failure, notice, ended) && failure.resetsAt! - this.now() <= SOON_MS;
    });
  }

  async tick(): Promise<void> {
    if (this.busy || this.gone) return;
    this.busy = true;
    try {
      await this.serial(() => this.pass());
    } finally {
      this.busy = false;
      this.leave();
    }
  }

  dispose(): void {
    this.gone = true;
    this.leave();
  }

  /** Releases the notices once no tick is posting and no answer is being handled, so that a post in flight is written down first. */
  private leave(): void {
    if (this.gone && !this.busy && this.answering === 0) this.release();
  }

  private async pass(): Promise<void> {
    fs.mkdirSync(this.host.dir, { recursive: true });
    this.doneSince();
    const runs = this.host.runs();
    for (const run of runs) {
      if (this.gone) return;
      // A disk error in one run is reported, and the other runs are still checked.
      try {
        await this.check(run);
      } catch (err) {
        this.report(run, errMessage(err));
      }
    }
    await this.dropGone(runs);
  }

  private serial(fn: () => Promise<void>): Promise<void> {
    const next = this.chain.then(fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private release(): void {
    for (const id of this.mine) fs.rmSync(this.ownerFile(id), { force: true });
    this.mine.clear();
  }

  /**
   * `listed` is from the start of the tick. It only decides whether the run may need anything; the run is read again
   * before it is acted on, as an earlier check may have changed it. A run whose list is stale and seems idle is seen on the next tick.
   */
  private async check(listed: ListedRun): Promise<void> {
    if (!listed.thisProject || !this.mayAct(listed)) return;
    const run = this.fresh(listed.id, () => true);
    if (!run) return;
    if (run.state === 'failed' && run.failure && run.ended !== undefined) {
      const { ended } = run;
      const failure = withReset(run.failure, ended, this.read(run.id));
      await this.dealt(run, ended);
      if (this.fresh(run.id, (r) => r.state === 'failed' && r.ended === ended)) return this.failed({ ...run, failure }, failure, ended);
      return;
    }
    await this.dealt(run, undefined);
    if (run.live === 'here' && run.limitUntil !== undefined) await this.waiting(run, run.limitUntil);
    await this.agentsLost(run);
    return this.completed(run);
  }

  /** The run as the store has it now, if it is this project's and `want` accepts it. */
  private fresh(id: string, want: (run: ListedRun) => boolean): ListedRun | undefined {
    const run = this.host.runs().find((r) => r.id === id);
    return run?.thisProject && want(run) ? run : undefined;
  }

  /**
   * Whether a listed run may need a post, a question, a wait or a note. It is decided from the list and the notice file,
   * not from the store, so that a tick with nothing to do reads the store once. Each case is a superset of what `check` acts on.
   */
  private mayAct(run: ListedRun): boolean {
    const notice = this.read(run.id);
    if (run.state === 'failed' && run.failure && run.ended !== undefined) {
      const { failure, ended } = run;
      if (notice.ended !== ended || !notice.told) return true;
      // Only answers are left for a told failure, and only for a limit: another model now, or a yes after the reset.
      return !notice.over && failure.kind === 'limit';
    }
    if (notice.asked !== undefined && !notice.over && notice.ended !== undefined) return true;
    if (this.untold(run, notice).length || this.isNewlyDone(run, notice)) return true;
    return run.live === 'here' && run.limitUntil !== undefined && run.limitUntil > this.now() && isNewWait(run.limitUntil, notice);
  }

  /**
   * A failure is posted once. A window with no chat for the run waits a while first, so that the window at the Mac can post it.
   * Read again after taking the notice, since another window may have posted it meanwhile.
   */
  private async failed(run: ListedRun, failure: Failure, ended: number): Promise<void> {
    const { id } = run;
    const now = this.now();
    const seen = this.read(id);
    if (seen.ended === ended && seen.told) return this.question(run, failure, ended);
    const freeAt = this.host.isInChat(id) ? 0 : run.background ? MINUTE_MS : 2 * MINUTE_MS;
    if (now - ended < freeAt || !this.take(id)) return;
    if (this.read(id).ended === ended && this.read(id).told) return this.question(run, failure, ended);
    // The chat only has the lead's words, as its turn went through. In the background, every failure is shown anyway.
    if (failure.agents && !run.background && now - ended < DAY_MS)
      this.alertOnce(id, `failed ${ended}`, `${run.workflow} stopped, as ${failure.agents} of its agents ${WHY[failure.kind]}: ${run.title}`);
    const notice = this.read(id);
    // A wait that was posted before keeps its reset time, whatever failed since.
    // This message is about its agents too, so they are not told again once the run goes on. Those that are stopped then are news.
    const base: Notice = { ...(notice.ended === ended ? notice : { waited: notice.waited, alerted: notice.alerted }), ...this.toldNow(lostAgents(run), notice, 0) };
    // Only a failure right after it went on by itself counts, so one that works for hours between two limits goes on each time.
    if (notice.ended !== ended && notice.auto && ended - notice.auto.at < NOWHERE_MS) base.auto = { ...notice.auto, nowhere: notice.auto.nowhere + 1 };
    const place = this.host.place(run.workflow, run.request);
    const isPosted = !!place && now - ended < DAY_MS;
    if (isPosted && (now - ended < MINUTE_MS || (this.retryAt.get(id) ?? 0) > now)) return;
    const programs = failure.kind === 'limit' && now - ended < DAY_MS ? untimed(run, failure) : [];
    if (programs.length) {
      const resetsAt = await this.lookUp(programs, failure);
      // It took a while, and the user may have resumed it.
      if (this.gone || !this.fresh(id, (r) => r.state === 'failed' && r.ended === ended)) return;
      base.resetsAt = resetsAt ?? null;
      failure = withReset(failure, ended, { ...base, ended });
      run = { ...run, failure };
    }
    // Before it is out, which can take long without a network: when the limit resets has to be known by then, see `goesOnSoon`.
    if (isPosted) this.write(id, { ...base, ended });
    // Nothing is posted here, so the question can go on at once.
    if (!isPosted) {
      this.write(id, { ...base, ended, told: true });
      return this.question(run, failure, ended);
    }
    const sent = await this.send(run, place, failureText(run, failure, now, this.goesOnAlone(failure, base, ended), this.other(run)));
    if (sent) this.write(id, { ...base, ended, place, told: true, thread: sent.ts });
  }

  /**
   * When the last limit of these programs resets, and what the failure says. Only some say it in the failure. Undefined if
   * one can't be found out: that is no problem to tell, as the user can resume the run.
   */
  private async lookUp(programs: AgentId[], failure: Failure): Promise<number | undefined> {
    const times = await Promise.all(programs.map(async (p) => this.host.resetOf?.(p)).map((x) => x.catch(() => undefined)));
    return times.every((at) => at !== undefined) ? Math.max(failure.resetsAt ?? 0, ...times) : undefined;
  }

  /**
   * Whether the run goes on by itself once its limit has reset. Not a day after that, as when the Mac was off: the
   * project may have moved on by then. And not once the user was asked, as their answer counts.
   */
  private goesOnAlone(failure: Failure, notice: Notice, ended: number): boolean {
    if (failure.kind !== 'limit' || failure.resetsAt === undefined || !this.host.goesOnAlone?.()) return false;
    if (failure.resetsAt - ended > MAX_WAIT_MS) return false;
    return notice.asked === undefined && this.now() < failure.resetsAt + DAY_MS && (notice.auto?.nowhere ?? 0) < MAX_NOWHERE;
  }

  /** The limit has reset, and nobody has to say yes. It is set over first, as in `decide`, so that it goes on only once. */
  private async goOn(run: ListedRun, notice: Notice, place: AskPlace | undefined): Promise<void> {
    this.write(run.id, { ...notice, over: true, auto: { at: this.now(), nowhere: notice.auto?.nowhere ?? 0 } });
    try {
      await this.host.resume(run.id);
    } catch (err) {
      this.host.problem(`${run.workflow}: ${errMessage(err)}`);
      // Nobody pressed anything, so it has to be told in both places.
      this.host.alert?.(`The token limit has reset, but ${titleOf(run)} could not be continued.`);
      return this.note(run, place, notice, notContinued());
    }
    this.host.tell(`The token limit has reset, so ${titleOf(run)} goes on.`);
    return this.note(run, place, notice, goesOn());
  }

  /** A run with a background copy only waits for its own chat; any other run waits for a busy chat. */
  private hasToWait(run: ListedRun): boolean {
    return (!run.background || this.host.isInChat(run.id)) && this.host.chatBusy(run);
  }

  /**
   * The question for a usage limit that has reset. It is asked in VS Code once, and posted once in the channel.
   * A yes that could not be used yet is kept, and tried again on each tick for a day.
   */
  private async question(run: ListedRun, failure: Failure, ended: number): Promise<void> {
    if (failure.kind !== 'limit') return;
    if (failure.resetsAt === undefined || this.now() < failure.resetsAt + MINUTE_MS) return this.early(run, failure, ended);
    const { id } = run;
    const now = this.now();
    if (!this.take(id)) return;
    if (!this.fresh(id, (r) => r.state === 'failed' && r.ended === ended)) return;
    let notice = this.read(id);
    if (notice.ended !== ended || notice.over) return;
    const place = this.host.place(run.workflow, run.request);
    if (notice.asked !== undefined && now - notice.asked >= DAY_MS) {
      this.write(id, { ...notice, over: true });
      if (notice.yes) return this.yesOver(run, place, notice, notice.yes, notContinued());
      return this.note(run, place, notice, noAnswer());
    }
    if (notice.yes) return this.decide(run, notice, true, notice.yes, place, notice.model);
    if (this.goesOnAlone(failure, notice, ended)) {
      // Until the chat is free, the user can still say no, or name another model.
      if (this.hasToWait(run)) return this.hear(run, place, true);
      return this.goOn(run, notice, place);
    }
    const key = `${id}\n${ended}`;
    if (!this.asking.has(key)) {
      this.asking.add(key);
      notice = { ...notice, asked: notice.asked ?? now };
      this.write(id, notice);
      // Not awaited: the tick goes on, and the answer comes in its own turn. A question VS Code cannot show is reported.
      this.host
        .ask(`The token limit should have reset. Continue ${titleOf(run)}?`)
        .then((yes) => {
          this.answering++;
          return this.serial(() => this.answer(id, ended, yes)).finally(() => {
            this.answering--;
            this.leave();
          });
        })
        .catch((err) => this.report(run, errMessage(err)));
    }
    await this.postQuestion(run, place, notice);
    return this.hear(run, place);
  }

  /**
   * Before the limit resets, nothing is asked, but the failure says that another model can take over now. A yes that
   * waits for a busy chat is tried on each tick. A limit without a reset time is listened to for a day.
   */
  private async early(run: ListedRun, failure: Failure, ended: number): Promise<void> {
    const { id } = run;
    if (!this.take(id) || !this.fresh(id, (r) => r.state === 'failed' && r.ended === ended)) return;
    const notice = this.read(id);
    if (notice.ended !== ended || notice.over || !notice.told) return;
    const place = this.host.place(run.workflow, run.request);
    if (notice.yes) return this.decide(run, notice, true, notice.yes, place, notice.model);
    if (failure.resetsAt === undefined && this.now() - ended >= DAY_MS) return this.write(id, { ...notice, over: true });
    return this.hear(run, place, true);
  }

  /**
   * Reads what was written after the question in its thread, and acts on the first reply that is new.
   * A post that fails is not counted: the same reply is read again, and answered, on a later tick.
   * `early`: before the reset, where only another model can be chosen, and the replies to the failure count.
   */
  private async hear(run: ListedRun, place: AskPlace | undefined, early = false): Promise<void> {
    const { id } = run;
    const notice = this.read(id);
    const after = early ? (notice.early ?? notice.thread) : notice.after;
    if (!place || notice.yes !== undefined || notice.over || (early ? notice.deaf : notice.silent) || after === undefined || notice.thread === undefined) return;
    if (!notice.place || !samePlace(place, notice.place)) return;
    const now = this.now();
    const last = this.looked.get(id);
    const fast = now - ((early ? notice.ended : notice.asked) ?? now) < FAST_LOOK_MS;
    if ((!fast && last !== undefined && now - last < SLOW_LOOK_MS) || (this.retryAt.get(id) ?? 0) > now) return;
    this.looked.set(id, now);
    let reply: Reply | undefined;
    try {
      reply = await (await this.host.messenger(place.on)).replyBy(place.person, place.channel, notice.thread, after, shortId(id));
    } catch (err) {
      this.problem(run, place.on, err);
      return;
    }
    // Read again, as the notice may have been answered while the reply was asked for.
    const current = this.read(id);
    const stillAfter = early ? (current.early ?? current.thread) : current.after;
    if (!reply || current.yes !== undefined || current.over || stillAfter !== after) return;
    // The run and the channel are read again too: a resume in VS Code or a changed channel makes the reply stale.
    // Then nothing is posted or resumed from it; the next tick tells the thread, or asks the new channel.
    const nowPlace = this.host.place(run.workflow, run.request);
    if (this.gone || !this.mine.has(id) || !nowPlace || !samePlace(nowPlace, notice.place) || !this.fresh(id, (r) => r.state === 'failed' && r.ended === current.ended)) return;
    const said = normalize(reply.text);
    const again = early ? this.earlyHint(run, current) : ASK_AGAIN;
    if (current.heard !== undefined && CONFIRMS.has(said)) return this.choose(run, current, current.heard, nowPlace, early, true);
    if (current.heard !== undefined && DENIES.has(said)) return this.replyPost(run, nowPlace, current, early ? again : questionOf(run, nowPlace), { heard: undefined }, early);
    // Before the reset only a model is an answer, so what was heard is only confirmed if it names one.
    if (reply.spoken && reply.text && (!early || continueWith(reply.text) !== undefined)) return this.replyPost(run, nowPlace, current, heard(reply.text), { heard: reply.text }, early);
    if (reply.spoken && !reply.text) {
      if (reply.problem) this.report(run, reply.problem);
      return this.replyPost(run, nowPlace, current, NOT_HEARD, { heard: undefined }, early);
    }
    return this.choose(run, current, reply.text, nowPlace, early, false);
  }

  /**
   * Acts on what the user answered: another model, or after the reset a yes or a no. Anything else is asked again.
   * `confirmed`: they said yes to what was heard of a voice message, which counts as a yes after the reset.
   */
  private async choose(run: ListedRun, notice: Notice, text: string, place: AskPlace, early: boolean, confirmed: boolean): Promise<void> {
    const word = continueWith(text);
    if (word !== undefined) {
      const named = this.host.model ? await this.host.model(run, word).catch((err: unknown) => (this.report(run, errMessage(err)), undefined)) : { known: [] };
      if (!named) return;
      if (!named.found) return this.replyPost(run, place, notice, unknownModel(run, word, named.known), { heard: undefined }, early);
      // The notice may have changed while the models were read.
      const current = this.read(run.id);
      if (current.yes !== undefined || current.over) return;
      return this.decide(run, current, true, 'reply', place, named.found);
    }
    const said = normalize(text);
    if (confirmed || (!early && CONFIRMS.has(said)))
      return early ? this.replyPost(run, place, notice, this.earlyHint(run, notice), { heard: undefined }, early) : this.decide(run, notice, true, 'reply', place);
    if (DENIES.has(said)) return this.decide(run, notice, false, 'reply', place);
    return this.replyPost(run, place, notice, early ? this.earlyHint(run, notice) : ASK_AGAIN, { heard: undefined }, early);
  }

  private earlyHint(run: ListedRun, notice: Notice): string {
    const alone = !!run.failure && this.goesOnAlone(run.failure, notice, run.ended ?? 0);
    const resetsAt = run.failure?.resetsAt;
    const start = !alone
      ? 'The limit has not reset yet.'
      : resetsAt !== undefined && this.now() >= resetsAt + MINUTE_MS
        ? `The limit has reset, and it goes on by itself as soon as the chat is free. ${OR_NO}`
        : `The limit has not reset yet. It goes on by itself then. ${OR_NO}`;
    return `${start} ${withAnother(run, this.other(run))}`;
  }

  /** Posts an answer to a reply in the thread. The reply counts as read only once the post is out, so a failed post is tried again. */
  private async replyPost(run: ListedRun, place: AskPlace, notice: Notice, text: string, patch: Notice, early = false): Promise<void> {
    const sent = await this.send(run, place, text, notice.thread);
    if (!sent) return;
    const next: Notice = { ...notice, ...patch };
    // A post that may have arrived has no id, so the replies are not read again: they may be answered twice.
    if (sent.ts === undefined) next[early ? 'deaf' : 'silent'] = true;
    else next[early ? 'early' : 'after'] = sent.ts;
    this.write(run.id, next);
  }

  /** The question goes into the thread of the failure, or as a new message when there is none or the channel changed. */
  private async postQuestion(run: ListedRun, place: AskPlace | undefined, notice: Notice): Promise<void> {
    const { id } = run;
    if (!place || (this.retryAt.get(id) ?? 0) > this.now()) return;
    // Another channel or another person is a new message, and what was heard there is not for this one.
    const moved = notice.place !== undefined && !samePlace(notice.place, place);
    if (!moved && (notice.after !== undefined || notice.silent)) return;
    const inThread = !moved && notice.thread !== undefined;
    const text = inThread ? questionOf(run, place) : `${labelOf(run.workflow, run)}\n\n${questionOf(run, place)}`;
    const sent = await this.send(run, place, text, inThread ? notice.thread : undefined);
    if (!sent) return;
    const next: Notice = { ...notice, place, thread: inThread ? notice.thread : sent.ts, after: sent.ts };
    if (moved) {
      delete next.heard;
      delete next.silent;
    }
    if (sent.ts === undefined) next.silent = true;
    this.write(id, next);
  }

  /** A button of the notification. A closed notification answers nothing, and a late answer does nothing once it is over. */
  private async answer(id: string, ended: number, yes: boolean | undefined): Promise<void> {
    if (yes === undefined || this.gone || !this.mine.has(id)) return;
    // Read again, as a tick may have changed the notice or the run since the question was asked.
    const notice = this.read(id);
    const run = this.host.runs().find((r) => r.id === id);
    // A kept yes is not changed by a later answer: the tick resumes it.
    if (!run || notice.ended !== ended || notice.over || notice.yes !== undefined || run.state !== 'failed' || run.ended !== ended) return;
    await this.decide(run, notice, yes, 'button', this.host.place(run.workflow, run.request));
  }

  /**
   * Acts on a yes or a no. A no is over. A yes is kept while the chat it waits for is busy, and resumes the run otherwise.
   * The run is set over before it is resumed, so that a second answer does nothing.
   * A yes that was kept is not noted again when it is resumed, except for a button, which is told in the thread.
   * `place` is the channel of the workflow now, which the caller has checked is the one the question went to.
   * `model`: the yes asked for another model of the same agent. It is kept with a yes that waits.
   */
  private async decide(run: ListedRun, notice: Notice, yes: boolean, by: 'reply' | 'button', place: AskPlace | undefined, model?: Notice['model']): Promise<void> {
    const { id } = run;
    // The run is looked up anew, as it may have failed anew or been resumed since the caller read it.
    if (notice.over || notice.ended !== run.ended || !this.fresh(id, (r) => r.state === 'failed' && r.ended === run.ended)) return;
    if (!yes) {
      this.write(id, { ...notice, over: true });
      return this.note(run, place, notice, by === 'reply' ? stays() : dealt());
    }
    if (this.hasToWait(run)) {
      // Said once: the yes is only kept after that.
      if (notice.yes === undefined) await this.yesNote(run, place, notice, BUSY, by);
      this.write(id, { ...notice, yes: by, ...(model && { model }) });
      return;
    }
    const kept = notice.yes !== undefined;
    this.write(id, { ...notice, over: true, yes: by, ...(model && { model }) });
    try {
      await this.host.resume(id, model?.value || undefined, model?.agent);
    } catch (err) {
      this.host.problem(`${run.workflow}: ${errMessage(err)}`);
      return this.yesOver(run, place, notice, by, notContinued());
    }
    if (by === 'button') return this.note(run, place, notice, dealt());
    if (!kept) return this.note(run, place, notice, model ? continuingWith(model.label) : continuing());
  }

  /**
   * The agents that were stopped while the run goes on, and that the user hasn't heard about: one message is for all
   * within an hour. And all whose work is missing in a run that is done, once more, as it won't be done any more.
   */
  private untold(run: ListedRun, notice: Notice): RunAgent[] {
    const now = this.now();
    if (run.live === 'elsewhere') return [];
    if (run.state === 'done') {
      const { ended } = run;
      // The lead may still say that nothing is missing.
      return ended === undefined || ended === notice.done || now - ended < MINUTE_MS || now - ended >= DAY_MS ? [] : lostAgents(run);
    }
    if (run.live !== 'here' || !(run.state === 'working' || run.state === 'waiting') || now - run.updated >= DAY_MS) return [];
    // It may fail in a moment, and then that is the news.
    if (run.failsAt !== undefined && now < run.failsAt + LATE_MS) return [];
    const list = lostAgents(run).filter((a) => {
      const told = notice.lost?.[a.failure!.kind];
      return a.ended !== undefined && now - a.ended < DAY_MS && !(told && a.ended <= Math.max(told.at, told.until));
    });
    // The lead may start them again at once, and then it is no news. More of them may come too.
    return list.some((a) => now - a.ended! >= MINUTE_MS) ? list : [];
  }

  /** `covers`: more agents that are stopped within this time are no news. */
  private toldNow(lost: RunAgent[], notice: Notice, covers: number): Pick<Notice, 'lost'> {
    const at = this.now();
    const told = { ...notice.lost };
    for (const { failure } of lost) told[failure!.kind] = { at, until: at + covers };
    return Object.keys(told).length ? { lost: told } : {};
  }

  /** The run doesn't fail over them, so the user would not hear of it otherwise. */
  private async agentsLost(listed: ListedRun): Promise<void> {
    const { id } = listed;
    if (!this.untold(listed, this.read(id)).length || !this.take(id)) return;
    const run = this.fresh(id, () => true);
    const lost = run ? this.untold(run, this.read(id)) : [];
    if (!run || !lost.length) return;
    const isDone = run.state === 'done';
    // In the background, the end of a run is shown anyway, with what is missing.
    if (!isDone || !run.background)
      this.alertOnce(
        id,
        isDone ? `done ${run.ended}` : ['lost', ...new Set(lost.map((a) => a.failure!.kind)), Math.max(...lost.map((a) => a.ended!))].join(' '),
        `${run.workflow}: ${lostText(lost)}. ${isDone ? 'The run is marked as done without their work' : 'The run goes on without them'}: ${run.title}`,
      );
    const place = isDone && this.host.answered?.(run) ? undefined : this.host.place(run.workflow, run.request);
    if (place) {
      if ((this.retryAt.get(id) ?? 0) > this.now() || !(await this.send(run, place, lostNews(run, lost, this.now())))) return;
    }
    // Read again, as the post took a while.
    const current = this.read(id);
    this.write(id, { ...current, ...(isDone && { done: run.ended }), ...this.toldNow(lost, current, HOUR_MS) });
  }

  /** Its end is news: the lead has had a moment to say more, and it is not from before Antiphon told about this. */
  private isNewlyDone(run: ListedRun, notice: Notice): boolean {
    const { ended } = run;
    if (run.state !== 'done' || run.live === 'elsewhere' || ended === undefined || ended === notice.done) return false;
    const ago = this.now() - ended;
    return ago >= MINUTE_MS && ago < DAY_MS && ended >= this.doneSince();
  }

  /** A run that is done is posted once. In VS Code, the chat or the news of the background says it already. */
  private async completed(listed: ListedRun): Promise<void> {
    const { id } = listed;
    if (!this.isNewlyDone(listed, this.read(id)) || (this.retryAt.get(id) ?? 0) > this.now() || !this.take(id)) return;
    const run = this.fresh(id, (r) => this.isNewlyDone(r, this.read(id)));
    // With work missing, `agentsLost` says that it is done.
    if (!run || lostAgents(run).length) return;
    const place = this.host.answered?.(run) || this.host.heard?.(run) ? undefined : this.host.place(run.workflow, run.request);
    if (place) {
      const head = `${labelOf(run.workflow, run)}\n\n${doneHead(run)}`;
      if (!(await this.send(run, place, `${head}${doneRest(run)}`, undefined, head))) return;
    }
    // Also without a place, so that a channel that is chosen later doesn't get old news.
    this.write(id, { ...this.read(id), done: run.ended });
  }

  /**
   * Since when completed runs are told: the first time that a version which does so looked at them. Otherwise an update
   * would post all runs of the last day at once. It is next to the notices, as each file among them belongs to a run.
   */
  private doneSince(): number {
    if (this.since !== undefined) return this.since;
    const file = `${this.host.dir}-done-since`;
    try {
      fs.writeFileSync(file, String(this.now()), { flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const since = Number(fs.readFileSync(file, 'utf8'));
    // Empty while another window is still writing it, so it is read again.
    if (!since) return Infinity;
    return (this.since = since);
  }

  private alertOnce(id: string, key: string, text: string): void {
    const notice = this.read(id);
    if (notice.alerted === key) return;
    this.write(id, { ...notice, alerted: key });
    this.host.alert?.(text);
  }

  /** A wait is posted once for each reset time, and only while it is still on. */
  private async waiting(run: ListedRun, until: number): Promise<void> {
    const { id } = run;
    const now = this.now();
    if (until <= now || !isNewWait(until, this.read(id)) || (this.retryAt.get(id) ?? 0) > now) return;
    const place = this.host.place(run.workflow, run.request);
    if (!place || !this.take(id)) return;
    if (!this.fresh(id, (r) => r.live === 'here' && r.limitUntil === until)) return;
    const notice = this.read(id);
    if (!isNewWait(until, notice)) return;
    if (await this.send(run, place, waitText(run, until))) this.write(id, { ...notice, waited: until });
  }

  /**
   * A question whose run is no longer waiting for it is over, and the thread is told.
   * A kept yes is over without a note: the user already answered it, and the thread is not told twice.
   */
  private async dealt(run: ListedRun, ended: number | undefined): Promise<void> {
    const { id } = run;
    const seen = this.read(id);
    if (seen.asked === undefined || seen.over || seen.ended === ended) return;
    if (!this.take(id)) return;
    const notice = this.read(id);
    if (notice.asked === undefined || notice.over || notice.ended === ended) return;
    this.write(id, { ...notice, over: true });
    if (notice.yes === undefined) await this.note(run, this.host.place(run.workflow, run.request), notice, dealt());
  }

  /** Notices of runs that are gone are removed, by any window that may take them. */
  private async dropGone(runs: ListedRun[]): Promise<void> {
    const known = new Set(runs.map((r) => r.id));
    for (const name of fs.readdirSync(this.host.dir)) {
      const match = /^(.+)\.(json|owner)$/.exec(name);
      if (!match || known.has(match[1]) || !this.take(match[1])) continue;
      const id = match[1];
      const notice = this.read(id);
      // The run is gone, so the place the question went to is the only one there is.
      if (notice.asked !== undefined && !notice.over && notice.yes === undefined) await this.note({ id }, notice.place, notice, dealt());
      fs.rmSync(this.noticeFile(id), { force: true });
      fs.rmSync(this.ownerFile(id), { force: true });
      this.mine.delete(id);
    }
  }

  /**
   * A note in the thread of the failure, sent only while the question is still in the place it went to.
   * It is not retried: the answer it tells about is already kept, and a note must not hold back a post.
   */
  private async note(run: { id: string; workflow?: string }, place: AskPlace | undefined, notice: Notice, text: string): Promise<void> {
    if (!place || !notice.thread || !notice.place || !samePlace(place, notice.place)) return;
    try {
      const post = await this.host.messenger(place.on);
      await post.post(place.channel, text, { thread: notice.thread });
    } catch (err) {
      this.problem(run, place.on, err);
    }
  }

  /** A note about a yes goes to VS Code when the yes was a button, and to the thread when it was a reply. */
  private async yesNote(run: ListedRun, place: AskPlace | undefined, notice: Notice, text: string, by: 'reply' | 'button'): Promise<void> {
    if (by === 'button') return this.host.tell(text);
    return this.note(run, place, notice, text);
  }

  /** A yes that is over for good. A button was answered in VS Code, so the thread is told once that it is over, as for a resume. */
  private async yesOver(run: ListedRun, place: AskPlace | undefined, notice: Notice, by: 'reply' | 'button', text: string): Promise<void> {
    if (by === 'button') await this.note(run, place, notice, dealt());
    return this.yesNote(run, place, notice, text, by);
  }

  /**
   * Returns what was posted, or nothing when the post should be tried again.
   * A post that may have arrived is not tried again by itself, so it has no id but is not nothing.
   * `spoken`: what a voice message says of it, if not all.
   */
  private async send(run: { id: string; workflow?: string }, place: AskPlace, text: string, thread?: string, spoken = text): Promise<{ ts?: string } | undefined> {
    try {
      const post = await this.host.messenger(place.on);
      const ts = await post.post(place.channel, text, { thread, to: place.person, ...(place.aloud && { aloud: aloudOf(spoken, run.workflow) }) });
      return { ts };
    } catch (err) {
      this.problem(run, place.on, err);
      if (err instanceof MaybePosted) return {};
      this.retryAt.set(run.id, this.now() + RETRY_MS);
      return undefined;
    }
  }

  private problem(run: { id: string; workflow?: string }, on: MessengerId, err: unknown): void {
    this.report(run, `${MESSENGERS[on]} has a problem: ${errMessage(err)}`);
  }

  /** Said once for each run and text, so that a problem that comes back on each tick is not repeated. */
  private report(run: { id: string; workflow?: string }, text: string): void {
    const full = `${run.workflow ? `${run.workflow}: ` : ''}${text}`;
    const key = `${run.id}\n${full}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.host.problem(full);
  }

  /** Takes the notice unless a live window holds it. A window whose program is gone, or that started before this boot, keeps nothing. */
  private take(id: string): boolean {
    if (this.mine.has(id)) return true;
    const file = this.ownerFile(id);
    if (fs.existsSync(file)) {
      if (this.isLive(file)) return false;
      // Renamed before it is removed, so that a window that races us finds nothing to remove.
      const old = `${file}.${randomUUID()}.old`;
      try {
        fs.renameSync(file, old);
        fs.rmSync(old, { force: true });
      } catch {
        return false;
      }
    }
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, id: this.id }), { flag: 'wx' });
    } catch {
      return false;
    }
    this.mine.add(id);
    return true;
  }

  private isLive(file: string): boolean {
    const mtime = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    try {
      const owner = JSON.parse(fs.readFileSync(file, 'utf8')) as Owner;
      // The boot time is real time: a fake clock in a test must not make an owner look older or newer.
      const booted = Date.now() - os.uptime() * 1000;
      return owner.id !== this.id && alive(owner.pid) && mtime >= booted;
    } catch {
      // Not readable yet, or not an owner file: a young one may still be written, so it is kept.
      return Date.now() - mtime < WRITING_MS;
    }
  }

  private read(id: string): Notice {
    try {
      return JSON.parse(fs.readFileSync(this.noticeFile(id), 'utf8')) as Notice;
    } catch {
      return {};
    }
  }

  private write(id: string, notice: Notice): void {
    const file = this.noticeFile(id);
    // Written to a new file and renamed, so that a read never sees half of it.
    const tmp = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(notice));
    fs.renameSync(tmp, file);
  }

  private noticeFile(id: string): string {
    return path.join(this.host.dir, `${id}.json`);
  }

  private ownerFile(id: string): string {
    return path.join(this.host.dir, `${id}.owner`);
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // Another user's program is still running, so its pid is not free.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function samePlace(a: AskPlace, b: AskPlace): boolean {
  return a.on === b.on && a.channel === b.channel && a.person === b.person;
}

const isNewWait = (until: number, notice: Notice): boolean => until > (notice.waited ?? 0) + (notice.waited ? SAME_WAIT_MS : 0);

function titleOf(run: Run): string {
  return `${run.workflow}${run.title ? `: ${run.title}` : ''}`;
}

/** Written by hand, not with toLocale, so that the text is the same on every Mac. */
function when(ms: number): string {
  const d = new Date(ms);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${DAY_NAMES[d.getDay()]} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]} at ${time}`;
}

/** What a failed run says. If its agents were stopped, it says so, as the lead itself had no error. */
function reasonOf(run: Run, failure: Failure): string {
  if (!failure.agents) return REASONS[failure.kind];
  return `It failed: ${ofIts(failure.agents)} ${WHY[failure.kind]}, and ${hasNoResult(run, run.at) ? 'the step they worked on has no result' : 'part of the step they worked on is missing'}.`;
}

const ofIts = (n: number) => `${n} of its agents`;
const MAX_NAMED = 3;
const MAX_NAME = 60;

function lostNews(run: ListedRun, lost: RunAgent[], now: number): string {
  const names = lost.slice(0, MAX_NAMED).map((a) => `“${a.title.length > MAX_NAME ? `${a.title.slice(0, MAX_NAME)}…` : a.title}”`);
  const more = lost.length - names.length;
  const { resetsAt } = failureOfLost(lost);
  const resets = resetsAt && resetsAt > now ? `The limit resets on ${when(resetsAt)}. ` : '';
  const goes =
    run.state === 'done'
      ? 'The run is marked as done, so check what they were to do before you rely on it.'
      : `The run ${run.state === 'waiting' ? 'waits for you now' : 'goes on'}. If it has to stop because of this, I tell you here how to continue it.`;
  return `${labelOf(run.workflow, run)}\n\n${lostText(lost, ofIts)}, and ${NOT_DONE_SINCE}: ${names.join(', ')}${more ? ` and ${more} more` : ''}.\n\n${resets}${goes}`;
}

/** Of what the lead said at the end. The rest is under Runs. */
const MAX_SUMMARY = 1500;
const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most)}…` : text);

/** Without the time it was stopped, as over a night. */
function doneHead(run: Run): string {
  const files = run.files?.length ?? 0;
  const took = Math.max(0, (run.ended ?? run.updated) - run.started - (run.paused ?? 0));
  return `Completed after ${span(took)}.${files ? ` ${files} ${files === 1 ? 'file' : 'files'} changed.` : ''}`;
}

function doneRest(run: Run): string {
  const named = (list: string[]) =>
    `${list
      .slice(0, MAX_NAMED)
      .map((x) => cut(x, MAX_NAME))
      .join('; ')}${list.length > MAX_NAMED ? ` and ${list.length - MAX_NAMED} more` : ''}`;
  const bad = run.report?.checks?.filter((c) => c.result === 'failed').map((c) => c.name) ?? [];
  const look = run.report?.look?.filter((l) => l.severity === 'high').map((l) => l.title) ?? [];
  const parts = [
    cut(run.summary?.trim() ?? '', MAX_SUMMARY),
    bad.length && `Checks that failed: ${named(bad)}`,
    look.length && `Look at this first: ${named(look)}`,
    `Open Runs in ${appName()} for the rest.`,
  ];
  return parts
    .filter(Boolean)
    .map((p) => `\n\n${p}`)
    .join('');
}

/** With the reset time that was looked up for this failure, if it was. */
function withReset(failure: Failure, ended: number, notice: Notice): Failure {
  if (notice.ended !== ended || notice.resetsAt === undefined || failure.kind !== 'limit') return failure;
  const { resetsAt: _said, ...rest } = failure;
  return notice.resetsAt === null ? rest : { ...rest, resetsAt: notice.resetsAt };
}

/** The programs whose limit was reached without saying when it resets: the lead's, or those that its stopped agents ran with. */
function untimed(run: Run, failure: Failure): AgentId[] {
  if (!failure.agents) return failure.resetsAt === undefined ? [run.agent] : [];
  // The last ones are those the run failed over. Others may be left from before it was resumed.
  const stopped = lostAgents(run)
    .filter((a) => a.step === run.at && a.failure?.kind === 'limit')
    .sort((a, b) => (b.ended ?? 0) - (a.ended ?? 0))
    .slice(0, failure.agents);
  const nameOf = (a: RunAgent) => a.by ?? HELPER_AGENTS[run.agent];
  const timed = new Set(stopped.filter((a) => a.failure!.resetsAt !== undefined).map(nameOf));
  // The run has a time, but not from whom, so there is nothing to compare it with.
  if (failure.resetsAt !== undefined && !timed.size) return [];
  return (Object.keys(HELPER_AGENTS) as AgentId[]).filter((id) => !timed.has(HELPER_AGENTS[id]) && stopped.some((a) => nameOf(a) === HELPER_AGENTS[id]));
}

/** Only agents of another program were stopped, so another model of the lead changes nothing for them. */
function byOthers(run: Run, failure: Failure): boolean {
  const here = failure.agents ? lostAgents(run).filter((a) => a.step === run.at) : [];
  return here.length > 0 && here.every((a) => a.by && a.by !== HELPER_AGENTS[run.agent]);
}

function failureText(run: Run, failure: Failure, now: number, alone: boolean, other?: string): string {
  const resetsAt = failure.kind === 'limit' ? failure.resetsAt : undefined;
  const ending = !resetsAt
    ? `Open Runs in ${appName()} to read more and to resume it.`
    : resetsAt > now
      ? `It resets on ${when(resetsAt)}. ${alone ? `It goes on by itself then. ${OR_NO}` : 'I will ask you then whether to continue.'}`
      : `It should have reset by now, so ${alone ? 'it goes on by itself in a moment' : 'I will ask you whether to continue'}.`;
  // Most limits are of one model, so another one of the same agent can go on with the same conversation at once.
  const atOnce = failure.kind === 'limit' && !byOthers(run, failure) ? `\n\n${withAnother(run, other)}` : '';
  return `${labelOf(run.workflow, run)}\n\n${reasonOf(run, failure)}\n\n${ending}${atOnce}`;
}

function waitText(run: Run, until: number): string {
  return `${labelOf(run.workflow, run)}\n\nThe token limit is reached (429). It waits, and goes on by itself on ${when(until)}.`;
}

/** How to continue now with another model, or another agent. Antiphon never swaps by itself, also when a run goes on alone: another agent gets the project. */
/** `other`: an agent the user is signed in to besides the run's own; without one, no other agent is offered. */
function withAnother(run: Run, other?: string): string {
  const agent = HELPER_AGENTS[run.agent] ?? run.agent;
  const swap = other ? ` Another agent can take over too, such as “continue with ${other}”, for this run only.` : '';
  return `To continue now with another ${agent} model, reply “continue with” and its name${run.agent === 'claude' ? ', such as “continue with sonnet”' : ''}.${swap}${byId(run, 'that')}`;
}

function unknownModel(run: Run, word: string, known: string[]): string {
  const agent = HELPER_AGENTS[run.agent] ?? run.agent;
  const list = known.length ? ` It has ${known.join(', ')}.` : '';
  return `I don't know “${word}” as a model of ${agent} or as another agent you are signed in to, or it fits more than one.${list} Reply “continue with” and one of them.`;
}

/** Telegram has no threads, so its question is a reply to the message itself. */
function questionOf(run: Run, place: AskPlace): string {
  const reply = place.on === 'telegram' ? 'Reply to this message' : 'Reply in this thread';
  return `The token limit should have reset by now. Do you want to continue ${titleOf(run)}?\n\n${reply} with yes or no, or with “continue with” and another model.${byId(run, 'your answer')}`;
}

/** The start of the run's id answers without a reply. A shorter one would not be taken, so it isn't offered. */
function byId(run: Run, what: string): string {
  const tag = shortId(run.id);
  return /^[0-9a-f]+$/.test(tag) && tag.length >= MIN_TAG ? ` Or write a new message that starts with ${tag.slice(0, MIN_TAG)} and ${what}.` : '';
}

/** A voice message says the workflow and title in place of the label, without the slash, and a full stop ends that line. */
const aloudOf = (text: string, workflow?: string): string => {
  const said = workflow
    ? text.replace(
        /^\[[^\]\n]*\]/,
        (label) =>
          label
            .slice(1, -1)
            .split(' · ')
            .find((p) => p.startsWith(workflow)) ?? '',
      )
    : text;
  return said.replace(/^\//, '').replace('\n', '.\n');
};
