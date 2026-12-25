import { parseReply, type AskView } from '../agents/common/asks';
import type { Conversation } from '../conversation';
import { MaybePosted, MESSENGERS, type Messenger, type MessengerId } from '../messengers/api';
import { errMessage } from '../util';
import type { AskPlace } from '../workflows/api';

/** Whoever sits at the Mac answers there, and nothing is posted. */
const AFTER_MS = 60_000;
/** The lead can go on by itself shortly after it stopped, when a helper has reported. */
const SETTLED_MS = 4000;
const EVERY_MS = 10_000;
/** Later, replies are looked for less often. */
const SOON_MS = 10 * 60_000;
const LATER_MS = 30_000;
const MAX_SAID = 3000;

interface Host {
  /** Where the user wants to be asked by this workflow. */
  place(workflow: string): AskPlace | undefined;
  messenger(id: MessengerId): Promise<Pick<Messenger, 'post' | 'replyBy'>>;
  /** The messenger could not be asked. */
  problem(text: string): void;
  waits?: { after: number; settled: number; every: number };
}

/** Something that waits for the user. Without `ask`, the lead ended its turn and waits for words. */
interface Open {
  ask?: AskView;
  place: AskPlace;
  /** The message with it; only replies after that count. */
  ts?: string;
  posted?: number;
  timer?: NodeJS.Timeout;
  closed?: boolean;
  /** The reply there is the answer. */
  byReply?: boolean;
}

/**
 * Asks the user in Slack, Discord or Telegram when a workflow waits for them, if they chose a channel for it, and passes their reply on.
 * Only replies of the person they chose count. Whether something may run or be changed is never decided there.
 */
export class AskOutside {
  private readonly followed = new Set<Follower>();

  constructor(private readonly host: Host) {}

  follow(c: Conversation): void {
    const f = new Follower(c, this.host);
    this.followed.add(f);
    c.on('disposed', () => {
      f.dispose();
      this.followed.delete(f);
    });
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

  constructor(private readonly c: Conversation, private readonly host: Host) {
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

  private get waits() {
    return this.host.waits ?? { after: AFTER_MS, settled: SETTLED_MS, every: 0 };
  }

  private waitsForWords(): boolean {
    return !this.gone && this.c.run?.state === 'waiting' && !this.c.busy && !this.c.waitingForAnswer;
  }

  private begin(ask: AskView | undefined): void {
    const place = this.c.workflowName && this.host.place(this.c.workflowName);
    if (!place || this.gone) return;
    const open: Open = { ask, place };
    this.open = open;
    open.timer = setTimeout(() => void this.put(open), this.isThere ? 0 : this.waits.after);
  }

  /** It was answered, or no longer matters. */
  private close(): void {
    const { open } = this;
    if (!open) return;
    this.open = undefined;
    open.closed = true;
    clearTimeout(open.timer);
    if (open.byReply) return;
    this.isThere = false;
    if (open.ts) this.note('This no longer waits for you. It was answered or stopped in VS Code.');
  }

  /** The user may have changed the workflow since. */
  private isWanted({ closed, ask, place }: Open): boolean {
    const now = this.c.workflowName && this.host.place(this.c.workflowName);
    return !closed && (!!ask || this.waitsForWords()) && !!now && now.channel === place.channel && now.person === place.person;
  }

  private async put(open: Open): Promise<void> {
    if (!this.isWanted(open)) return this.open === open ? this.close() : undefined;
    const { place, ask } = open;
    const { run } = this.c;
    if (this.thread && (this.thread.channel !== place.channel || (this.thread.run && this.thread.run !== run?.id))) this.thread = undefined;
    const isFirst = !this.thread;
    const title = `${this.c.workflowName}${run?.title ? `: ${run.title}` : ''}`;
    // What is asked for could hold a key or a path, and the whole channel would see it.
    const text = ask?.kind === 'permission' ? 'It needs your permission for something. Allow or deny it in VS Code.' : questionText(ask, this.said, place.on);
    const work = this.posting.then(async () => {
      if (open.closed) return;
      const ts = await (await this.host.messenger(place.on)).post(place.channel, isFirst ? `${title}\n\n${text}` : text, { thread: this.thread?.ts, to: place.person });
      open.ts = ts;
      open.posted = Date.now();
      this.thread = { run: run?.id, on: place.on, channel: place.channel, ts: this.thread?.ts ?? ts };
      this.told = this.said = ''; // with the next question it isn't said again
    });
    this.posting = work.catch(() => {});
    try {
      await work;
    } catch (err) {
      this.problem(place.on, err);
      // The Mac may be offline for a moment.
      if (!open.closed && !(err instanceof MaybePosted)) open.timer = setTimeout(() => void this.put(open), this.waits.every || LATER_MS);
      return;
    }
    if (open.closed) {
      if (open.ts) this.note('This no longer waits for you. It was answered or stopped in VS Code.');
      return;
    }
    if (ask?.kind !== 'permission') this.lookLater(open);
  }

  private lookLater(open: Open): void {
    if (open.closed) return;
    open.timer = setTimeout(() => void this.look(open), this.waits.every || (Date.now() - open.posted! < SOON_MS ? EVERY_MS : LATER_MS));
  }

  private async look(open: Open): Promise<void> {
    if (!this.isWanted(open)) return this.open === open ? this.close() : undefined;
    let reply: string | undefined;
    try {
      reply = await (await this.host.messenger(open.place.on)).replyBy(open.place.person, open.place.channel, this.thread!.ts, open.ts!);
      this.told = '';
    } catch (err) {
      this.problem(open.place.on, err);
    }
    if (open.closed) return;
    // Also not if it was switched off meanwhile.
    if (!reply || !this.isWanted(open)) return this.lookLater(open);
    const { ask } = open;
    if (ask?.kind === 'question') {
      const r = parseReply(reply, ask);
      if (r.type === 'repeat') return this.put(open);
      this.answered(open, r.type === 'skip' ? 'Skipped.' : `Got it: ${r.text}`);
      return this.c.answerQuestion(ask.id, r.type === 'skip' ? undefined : r.text);
    }
    this.answered(open, 'Got it. It goes on.');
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
    this.host.problem(`${this.c.workflowName ?? 'A workflow'} waits for you, but ${MESSENGERS[on]} has a problem: ${text}`);
  }
}

function questionText(ask: Extract<AskView, { kind: 'question' }> | undefined, said: string, on: MessengerId): string {
  const before = said.trim();
  const parts = [before.length > MAX_SAID ? `…${before.slice(-MAX_SAID)}` : before];
  if (ask) {
    const of = ask.total > 1 ? ` (${ask.number} of ${ask.total})` : '';
    parts.push([`**${ask.question.replace(/\s+/g, ' ').trim()}**${of}`, ...ask.options.map((o, i) => `${i + 1}. ${o.label}${o.description ? `: ${o.description}` : ''}`)].join('\n'));
  }
  const how = ask?.options.length ? `with ${ask.multiSelect ? 'one or more numbers, such as 1, 3,' : 'a number'} or in your own words` : 'in your own words';
  return [...parts, `${on === 'telegram' ? 'Reply to this message' : 'Reply in this thread'} ${how}.`].filter(Boolean).join('\n\n');
}
