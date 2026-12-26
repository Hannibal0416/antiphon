import { normalize, parseReply, speakableQuestion, type AskView } from '../agents/common/asks';
import type { Conversation } from '../conversation';
import { MaybePosted, MESSENGERS, MIN_TAG, taggedBy, type Messenger, type MessengerId, type Reply } from '../messengers/api';
import { errMessage } from '../util';
import type { AskPlace } from '../workflows/api';
import type { LiveAsk } from '../live/registry';
import type { ListedRun } from './api';
import { labelOf, shortId } from './status';

/** Whoever sits at the Mac answers there, and nothing is posted. */
const AFTER_MS = 60_000;
/** The lead can go on by itself shortly after it stopped, when a helper has reported. */
const SETTLED_MS = 4000;
const EVERY_MS = 10_000;
/** Later, replies are looked for less often. */
const SOON_MS = 10 * 60_000;
const LATER_MS = 30_000;
const MAX_SAID = 3000;
/** Listening takes longer than reading, and the text comes along. */
const MAX_ALOUD = 700;
/** Only these words alone. "Yes, but in blue" is another answer. */
export const CONFIRMS = new Set(['yes', 'yeah', 'yep', 'yes please', 'yes it is', "yes that's right", 'yes that is right', "that's right", 'that is right', 'right', 'correct', 'yes correct', 'ok', 'okay', 'sure', '是', '是的', '对', '对的', '好', '好的', '没错', '正确']);
export const DENIES = new Set(['no', 'nope', 'wrong', "no that's wrong", 'no that is wrong', "that's wrong", 'that is wrong', 'not right', '不', '不是', '不对', '错', '错了']);

interface Host {
  /** Where the user wants to be asked by this workflow. */
  place(workflow: string, request?: string): AskPlace | undefined;
  /** The run works on what the user wrote in the channel of its workflow, so they are there and not at the Mac. */
  isAway?(request: string | undefined): boolean;
  messenger(id: MessengerId): Promise<Pick<Messenger, 'post' | 'replyBy'>>;
  /** The messenger could not be asked. */
  problem(text: string): void;
  waits?: { after: number; settled: number; every: number };
  /** Questions that wait in the other VS Code windows on this Mac, from the live registry. */
  elsewhere?(): LiveAsk[];
  /** Other things of this window that wait for a reply in a messenger, such as a failure notice that asks whether to continue. */
  alsoWaiting?(): LiveAsk[];
  /** The remote chat, or the channel of a workflow: a plain message there is for the chat that was picked, or new work, and never taken as an answer here. */
  isRemote?(on: MessengerId, channel: string): boolean;
  /** Where a chat that isn't a workflow asks, while it is used from the remote chat. */
  chatPlace?(c: Conversation): AskPlace | undefined;
  /** What waits changed, so that the other windows can be told at once. */
  changed?(): void;
}

/**
 * A message that begins with the id of a run that may wait for an answer in this channel, as an answer without a reply
 * does. It is the user's answer to that run, not news for the inbox of the channel. A run of this project counts only
 * where its workflow asks; that of another project is not known here, so its id alone counts.
 */
export function isRunAnswer(text: string, on: MessengerId, channel: string, runs: ListedRun[], place: (workflow: string, request?: string) => AskPlace | undefined): boolean {
  return runs.some((r) => {
    if (!mayWait(r) || !taggedBy(text, shortId(r.id))) return false;
    if (!r.thisProject) return true;
    const p = place(r.workflow, r.request);
    return p?.on === on && p.channel === channel;
  });
}

/** It may ask a question, or wait for words, or for an answer to its failure at a usage limit. */
const mayWait = (r: ListedRun) => r.state === 'waiting' || r.state === 'working' || (r.state === 'failed' && r.failure?.kind === 'limit');

/** Something that waits for the user. Without `ask`, the lead ended its turn and waits for words. */
interface Open {
  ask?: AskView;
  place: AskPlace;
  /** The message with it; only replies after that count. */
  ts?: string;
  /** What was understood of a voice message. It only counts once the user has confirmed it. */
  heard?: string;
  posted?: number;
  timer?: NodeJS.Timeout;
  closed?: boolean;
  /** The reply there is the answer. */
  byReply?: boolean;
  /** The short id of the run that asks; a message that begins with it answers too. */
  tag?: string;
}

/**
 * Asks the user in Slack, Discord or Telegram when a workflow waits for them, if they chose a channel for it, and passes their reply on.
 * Only replies of the person they chose count. Whether something may run or be changed is never decided there.
 */
export class AskOutside {
  private readonly followed = new Set<Follower>();

  constructor(private readonly host: Host) {}

  follow(c: Conversation): void {
    const f = new Follower(
      c,
      this.host,
      // Another run waits whose id begins with these letters too, in this window or in another one.
      (word, me) => [...this.followed].some((o) => o !== me && o.waitsFor(word)) || !!this.host.elsewhere?.().some((a) => a.tag?.startsWith(word)),
      (me) => this.isAlone(me),
    );
    this.followed.add(f);
    c.on('disposed', () => {
      f.dispose();
      this.followed.delete(f);
    });
  }

  /** The user answered it from the remote chat, with a plain message: that is not "in VS Code", and they are still there. */
  answeredThere(c: Conversation, answer: string): void {
    for (const f of this.followed) f.answeredThere(c, answer);
  }

  /** What waits in a messenger now, for the other windows. */
  waiting(): LiveAsk[] {
    return [...this.followed].flatMap((f) => f.waiting() ?? []);
  }

  /**
   * Only this question waits in its chat, in all windows, so a plain message there can only be meant for it. Not in the
   * remote chat, where a plain message goes to the chat that was picked.
   */
  private isAlone(me: Follower): boolean {
    const mine = me.waiting();
    if (!mine || this.host.isRemote?.(mine.on, mine.channel)) return false;
    const same = (a: LiveAsk) => a.on === mine.on && a.channel === mine.channel;
    return ![...this.followed].some((o) => o !== me && o.waiting() && same(o.waiting()!)) && !this.host.alsoWaiting?.().some(same) && !this.host.elsewhere?.().some(same);
  }

  dispose(): void {
    for (const f of this.followed) f.dispose();
    this.followed.clear();
  }
}

class Follower {
  private open: Open | undefined;
  private said = '';
  /** What comes next is said after a tool was used. */
  private anew = false;
  private settling: NodeJS.Timeout | undefined;
  /** All questions of a run are in one thread. */
  private thread: { run?: string; on: MessengerId; channel: string; ts: string } | undefined;
  /** The last answer came from there, so the user is there. */
  private isThere = false;
  /** One after the other, or an answer would be confirmed after the next question. */
  private posting = Promise.resolve();
  private told = '';
  private gone = false;

  constructor(
    private readonly c: Conversation,
    private readonly host: Host,
    /** Another run waits for an answer, and its id begins with these letters too. */
    private readonly shared: (word: string, me: Follower) => boolean,
    /** Nothing else waits in the same chat. */
    private readonly alone: (me: Follower) => boolean = () => false,
  ) {
    c.on('assistantText', (text: string) => {
      if (this.anew && text.trim()) {
        this.said = '';
        this.anew = false;
      }
      this.said = (this.said + text).slice(-2 * MAX_SAID);
    });
    c.on('tool', () => (this.anew = true));
    c.on('user', () => {
      this.said = '';
      if (this.open && !this.open.ask) this.close();
    });
    c.on('ask', (ask: AskView | undefined) => {
      this.close();
      if (ask) this.begin(ask);
    });
    // Its state is only sure once nothing goes on any more.
    for (const event of ['assistantEnd', 'tasks'] as const) {
      c.on(event, () => {
        clearTimeout(this.settling);
        this.settling = setTimeout(() => !this.open && this.waitsForWords() && this.begin(undefined), this.waits.settled);
      });
    }
  }

  dispose(): void {
    this.gone = true;
    clearTimeout(this.settling);
    this.close();
  }

  /** It waits in a messenger for an answer, by a run whose id begins with these letters. */
  waitsFor(word: string): boolean {
    return !!this.open?.ts && !this.open.closed && !!this.open.tag?.startsWith(word);
  }

  /** See `AskOutside.answeredThere`. */
  answeredThere(c: Conversation, answer: string): void {
    if (c === this.c && this.open) this.answered(this.open, `Got it: ${answer}`);
  }

  /** What waits in a messenger now, if anything. */
  waiting(): LiveAsk | undefined {
    const { open } = this;
    if (!open?.ts || open.closed) return undefined;
    return { on: open.place.on, channel: open.place.channel, label: this.label(), ts: open.ts, ...(open.tag && { tag: open.tag }) };
  }

  /** Whose question it is. A chat that isn't a workflow is named by its title. */
  private label(): string {
    return this.c.workflowName ? labelOf(this.c.workflowName, this.c.run) : `[${this.c.title ?? 'A chat'}]`;
  }

  /** Where it asks now: the remote chat for a chat that is used from there, also when it leads a workflow, or else the workflow's channel. */
  private placeNow(): AskPlace | undefined {
    return this.host.chatPlace?.(this.c) ?? (this.c.workflowName ? this.host.place(this.c.workflowName, this.c.run?.request) : undefined);
  }

  private get waits() {
    return this.host.waits ?? { after: AFTER_MS, settled: SETTLED_MS, every: 0 };
  }

  private waitsForWords(): boolean {
    return !this.gone && this.c.run?.state === 'waiting' && !this.c.busy && !this.c.waitingForAnswer;
  }

  private begin(ask: AskView | undefined): void {
    // In the remote chat only a question is asked, as the agent's reply is posted there at the end of the turn anyway.
    const inRemote = !!this.host.chatPlace?.(this.c);
    const place = inRemote && !ask ? undefined : this.placeNow();
    if (!place || this.gone) return;
    const { run } = this.c;
    const open: Open = { ask, place, ...(run && { tag: shortId(run.id) }) };
    this.open = open;
    // From the remote chat the user is away from the Mac, so nobody waits a minute for them to answer there.
    const now = this.isThere || inRemote || !!this.host.isAway?.(run?.request);
    open.timer = setTimeout(() => void this.put(open), now ? 0 : this.waits.after);
  }

  /** It was answered, or no longer matters. */
  private close(): void {
    const { open } = this;
    if (!open) return;
    this.open = undefined;
    open.closed = true;
    clearTimeout(open.timer);
    if (open.ts) this.host.changed?.();
    if (open.byReply) return;
    this.isThere = false;
    if (open.ts) this.note('This no longer waits for you. It was answered or stopped in VS Code.');
  }

  /** The user may have changed the workflow since. */
  private isWanted({ closed, ask, place }: Open): boolean {
    const now = this.placeNow();
    return !closed && (!!ask || this.waitsForWords()) && !!now && now.channel === place.channel && now.person === place.person;
  }

  private async put(open: Open): Promise<void> {
    if (!this.isWanted(open)) return this.open === open ? this.close() : undefined;
    const { place, ask } = open;
    const { run } = this.c;
    if (this.thread && (this.thread.channel !== place.channel || (this.thread.run && this.thread.run !== run?.id))) this.thread = undefined;
    open.heard = undefined;
    const isFirst = !this.thread;
    const title = this.c.workflowName ? `${this.c.workflowName}${run?.title ? `: ${run.title}` : ''}` : (this.c.title ?? 'A chat');
    // Every question says whose it is: other runs may ask in the same chat meanwhile. Only the first one says it aloud.
    const label = this.label();
    // What is asked for could hold a key or a path, and the whole channel would see it.
    const text = ask?.kind === 'permission' ? 'It needs your permission for something. Allow or deny it in VS Code.' : questionText(ask, this.said, place.on, open.tag, !!this.host.chatPlace?.(this.c));
    const spoken = ask?.kind === 'permission' ? text : aloudText(ask, this.said);
    // The Mac may be offline for a moment.
    if (!(await this.post(open, `${label}\n\n${text}`, isFirst ? `${title.replace(/^\//, '')}.\n${spoken}` : spoken, () => void this.put(open)))) return;
    if (ask?.kind !== 'permission') this.lookLater(open);
  }

  /** Only replies after this message count then. False if it isn't there, or nothing waits any more. */
  private async post(open: Open, text: string, aloud: string, again: () => void): Promise<boolean> {
    const { place } = open;
    const work = this.posting.then(async () => {
      if (open.closed) return;
      const ts = await (await this.host.messenger(place.on)).post(place.channel, text, { thread: this.thread?.ts, to: place.person, ...(place.aloud && { aloud }) });
      open.ts = ts;
      open.posted = Date.now();
      this.thread = { run: this.c.run?.id, on: place.on, channel: place.channel, ts: this.thread?.ts ?? ts };
      this.told = this.said = ''; // with the next question it isn't said again
      this.host.changed?.();
    });
    this.posting = work.catch(() => {});
    try {
      await work;
    } catch (err) {
      this.problem(place.on, err);
      if (!open.closed && !(err instanceof MaybePosted)) open.timer = setTimeout(again, this.waits.every || LATER_MS);
      return false;
    }
    if (open.closed && open.ts) this.note('This no longer waits for you. It was answered or stopped in VS Code.');
    return !open.closed;
  }

  private lookLater(open: Open): void {
    if (open.closed) return;
    open.timer = setTimeout(() => void this.look(open), this.waits.every || (Date.now() - open.posted! < SOON_MS ? EVERY_MS : LATER_MS));
  }

  private async look(open: Open): Promise<void> {
    if (!this.isWanted(open)) return this.open === open ? this.close() : undefined;
    let reply: Reply | undefined;
    try {
      reply = await (await this.host.messenger(open.place.on)).replyBy(open.place.person, open.place.channel, this.thread!.ts, open.ts!, open.tag, this.alone(this));
      this.told = '';
    } catch (err) {
      this.problem(open.place.on, err);
    }
    if (open.closed) return;
    // Also not if it was switched off meanwhile.
    if (!reply || !this.isWanted(open)) return this.lookLater(open);
    // A guess must not decide for another run. Asking again also makes only what is written after it count.
    if (reply.tagged && this.shared(reply.tagged, this)) return this.ambiguous(open, reply.tagged);
    // Something else may have begun to wait in the chat while the reply was read: then a plain message is for nobody.
    if (reply.plain && !this.alone(this)) return this.lookLater(open);
    const { ask, heard } = open;
    const said = normalize(reply.text);
    // With the options left and right, "right" is another answer. A plain yes or no was asked for.
    const isOption = said !== 'yes' && said !== 'no' && ask?.kind === 'question' && ask.options.some((o) => normalize(o.label) === said);
    if (heard !== undefined && !isOption) {
      if (CONFIRMS.has(said)) return this.take(open, heard);
      if (DENIES.has(said)) return this.put(open);
    }
    if (!reply.spoken) return this.take(open, reply.text, !!reply.tagged || !!reply.plain);
    if (reply.problem) this.problem(open.place.on, reply.problem);
    // The question again needs no yes.
    if (reply.text && ask?.kind === 'question' && parseReply(reply.text, ask).type === 'repeat') return this.put(open);
    await this.confirm(open, reply.text);
  }

  /** One wrong word could decide for the wrong thing, and nobody is at the Mac to notice it. */
  private async confirm(open: Open, heard: string): Promise<void> {
    const { ask, place } = open;
    const reply = place.on === 'telegram' ? 'Reply to this message' : 'Reply in this thread';
    const r = ask?.kind === 'question' ? parseReply(heard, ask) : undefined;
    const means = r?.type === 'skip' ? ', which skips the question' : r?.type === 'answer' && r.text !== heard ? `, which is **${r.text}**` : '';
    const text = heard ? `I heard: “${heard}”${means}. Is that right?\n\n${reply} with yes, or answer again.` : `I could not understand that. ${reply} and say it again, or write it.`;
    const aloud = heard ? `I heard: ${heard}${means}. Is that right?` : 'I could not understand that. Say it again, or write it.';
    // If this can't be posted, the same reply is found again.
    if (!(await this.post(open, text, aloud, () => void this.look(open)))) return;
    open.heard = heard || undefined;
    this.lookLater(open);
  }

  /** Both runs ask the user to write more of the id, which only one of them has. */
  private async ambiguous(open: Open, word: string): Promise<void> {
    const text = `“${word}” is the start of more than one run that waits for you. Write more of its id, such as ${open.tag}, or reply to the question.`;
    if (!(await this.post(open, text, text, () => void this.look(open)))) return;
    this.lookLater(open);
  }

  /**
   * `tagged`: it came by the run's id, or as a plain message, not as a reply, so the note says which run took it: a second
   * question could have come between reading and sending, and then the mistake is seen.
   */
  private async take(open: Open, reply: string, tagged = false): Promise<void> {
    const { ask } = open;
    const whose = this.c.workflowName ? `${this.c.workflowName}${this.c.run?.title ? `: ${this.c.run.title}` : ''}` : (this.c.title ?? 'the chat');
    const got = tagged ? `Got it for ${whose}` : 'Got it';
    if (ask?.kind === 'question') {
      const r = parseReply(reply, ask);
      if (r.type === 'repeat') return this.put(open);
      this.answered(open, r.type === 'skip' ? (tagged ? `${got}: skipped.` : 'Skipped.') : `${got}: ${r.text}`);
      return this.c.answerQuestion(ask.id, r.type === 'skip' ? undefined : r.text);
    }
    this.answered(open, `${got}. It goes on.`);
    // Not as a command: from here, only the work goes on.
    await this.c.sendText(reply.startsWith('/') ? `My answer: ${reply}` : reply).catch((err: unknown) => this.problem(open.place.on, err));
  }

  private answered(open: Open, text: string): void {
    open.byReply = this.isThere = true;
    this.note(text);
  }

  /** In the thread. */
  private note(text: string): void {
    const { thread } = this;
    if (!thread) return;
    this.posting = this.posting.then(async () => void (await (await this.host.messenger(thread.on)).post(thread.channel, text, { thread: thread.ts }))).catch((err: unknown) => this.problem(thread.on, err));
  }

  /** Once, not each time that it is tried again. */
  private problem(on: MessengerId, err: unknown): void {
    const text = errMessage(err);
    if (this.gone || text === this.told) return;
    this.told = text;
    this.host.problem(`${this.c.workflowName ?? this.c.title ?? 'A workflow'} waits for you, but ${MESSENGERS[on]} has a problem: ${text}`);
  }
}

/** `tag`: the run's short id, with which an answer needs no reply. `plain`: any message does, as it goes to the chat that asks. */
function questionText(ask: Extract<AskView, { kind: 'question' }> | undefined, said: string, on: MessengerId, tag?: string, plain = false): string {
  const before = said.trim();
  // Nothing was said since, such as when the question comes again.
  const parts = [before.length > MAX_SAID ? `…${before.slice(-MAX_SAID)}` : before || (ask ? '' : 'It waits for your answer.')];
  if (ask) {
    const of = ask.total > 1 ? ` (${ask.number} of ${ask.total})` : '';
    parts.push([`**${ask.question.replace(/\s+/g, ' ').trim()}**${of}`, ...ask.options.map((o, i) => `${i + 1}. ${o.label}${o.description ? `: ${o.description}` : ''}`)].join('\n'));
  }
  const how = ask?.options.length ? `with ${ask.multiSelect ? 'one or more numbers, such as 1, 3,' : 'a number'} or in your own words` : 'in your own words';
  const or = tag && /^[0-9a-f]+$/.test(tag) && tag.length >= MIN_TAG ? ` Or write a new message that starts with ${tag.slice(0, MIN_TAG)}, such as “${tag.slice(0, MIN_TAG)} ${ask?.options.length ? '1' : 'yes'}”.` : '';
  if (plain) return [...parts, `Answer ${how}.`].filter(Boolean).join('\n\n');
  return [...parts, `${on === 'telegram' ? 'Reply to this message' : 'Reply in this thread'} ${how}.${or}`].filter(Boolean).join('\n\n');
}

/** The same for the ear: the end of what was said, from the start of a sentence, and the question. */
function aloudText(ask: Extract<AskView, { kind: 'question' }> | undefined, said: string): string {
  const before = said.trim();
  const end = before.slice(-MAX_ALOUD);
  const start = before.length > MAX_ALOUD ? /[.!?。！？]\s|\n/.exec(end) : undefined;
  const heard = start ? `The start is in the text.\n${end.slice(start.index + start[0].length)}` : end;
  return [heard || (ask ? '' : 'It waits for your answer.'), ask && speakableQuestion(ask)].filter(Boolean).join('\n\n');
}
