import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { errMessage } from '../../util';
import { NoComments, type LiveComments, type OverlayTexts } from '../commentHelper';
import { commentsText } from '../comments';
import type { Look, ShareTarget } from '../screenShare';
import { nearScreen, type Shares, type UserScreen } from '../userScreen';
import { FAR_VERSION, type FarAnswer, type FarCalls, type FarEvent, type FarLook, type FarProblem, type FarQuestion } from './messages';

/** Pictures whose message may still be sent. */
const MOST_LOOKS = 5;

export interface EyesOptions {
  tell(event: FarEvent): PromiseLike<unknown>;
  /** The user is in this window, so its picture is the one that they mean. */
  isInFront(): boolean;
  /** Antiphon runs over there now. Only then the keys for comments are of use. */
  begun(): void;
  /** The user has written this, and it doesn't get to Antiphon any more. */
  lost(text: string): void;
  debug(text: string): void;
  screen?: UserScreen;
}

const isText = (x: unknown): x is string => typeof x === 'string';
const problemOf = (err: NoComments): FarProblem => ({ why: err.why, detail: err.message, ...(err.unsent && { unsent: err.unsent }) });
const keyOf = ({ kind, id }: Pick<ShareTarget, 'kind' | 'id'>) => `${kind} ${id}`;
/** What isn't a text stays as the overlay has it. */
const textsOf = (texts: unknown): Partial<OverlayTexts> => (texts && typeof texts === 'object' ? Object.fromEntries(Object.entries(texts).filter(([, text]) => isText(text))) : {});

/**
 * Antiphon Screen's side: it does on the user's Mac what Antiphon wants of the screen. The other computer is one that the
 * user works on, but what it asks for is still not taken on trust: it sees only what the user has chosen here in a list,
 * the window they are in, and what they send from the overlay.
 */
export class Eyes {
  private run: string | undefined;
  private readonly screen: UserScreen;
  /** What the user has chosen since Antiphon started. */
  private readonly chosen = new Map<string, ShareTarget>();
  private readonly shares = new Map<number, { share: Shares; looks: Map<number, Look> }>();
  private readonly lives = new Map<number, LiveComments>();
  private last = 0;

  constructor(private readonly o: EyesOptions) {
    this.screen = o.screen ?? nearScreen;
  }

  /** Never fails. The error would not arrive as it is. */
  async ask(question: FarQuestion): Promise<FarAnswer> {
    if (question?.version !== FAR_VERSION) return { no: 'version' };
    try {
      if (question.run !== this.run) {
        // Antiphon was started again, as after an update. Nobody would get what the one before had begun.
        this.dispose();
        this.run = question.run;
        this.o.begun();
      }
      if (!Object.hasOwn(this.does, question.what)) return { no: 'version' };
      return { value: await (this.does[question.what] as (about: unknown) => unknown)(question.with) };
    } catch (err) {
      return { no: 'failed', why: errMessage(err) };
    }
  }

  private readonly does: { [K in keyof FarCalls]: (about: Parameters<FarCalls[K]>[0]) => ReturnType<FarCalls[K]> | Promise<ReturnType<FarCalls[K]>> } = {
    hello: () => {},
    choose: async () => {
      const target = await this.screen.choose();
      if (!target || target === 'denied') return target;
      this.chosen.set(keyOf(target), target);
      const { kind, id, label, bounds } = target;
      return { kind, id, label, bounds };
    },
    start: ({ share, target }) => {
      const it = this.shares.get(share) ?? { share: this.screen.share(), looks: new Map() };
      this.shares.set(share, it);
      it.looks.clear();
      it.share.start(this.chosenOne(target));
    },
    look: async ({ share }) => {
      const it = this.shares.get(share);
      const look = await it?.share.look();
      return it && look && this.asFar(look, it.looks);
    },
    sent: ({ share, n }) => {
      const it = this.shares.get(share);
      const look = it?.looks.get(n);
      if (!it || !look) return;
      it.share.sent(look);
      for (const old of it.looks.keys()) if (old <= n) it.looks.delete(old);
    },
    forget: ({ share }) => this.shares.get(share)?.share.forget(),
    stop: ({ share }) => {
      this.shares.get(share)?.share.dispose();
      this.shares.delete(share);
    },
    picture: async () => {
      if (!this.o.isInFront()) throw new Error('go to this window first');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-picture-'));
      try {
        const file = path.join(dir, 'window.png');
        return (await this.screen.picture(file)) ? { data: fs.readFileSync(file, 'base64') } : 'denied';
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    comments: async ({ chat, texts }) => {
      try {
        const comments = await this.screen.comments({ chat: String(chat), texts: textsOf(texts) });
        return comments ? { comments } : {};
      } catch (err) {
        if (err instanceof NoComments) return { problem: problemOf(err) };
        throw err;
      }
    },
    live: ({ live, target, chat, texts }) => {
      const { kind, id } = this.chosenOne(target);
      const { run } = this;
      const it = this.screen.live({
        target: { kind, id },
        chat: String(chat),
        texts: textsOf(texts),
        ready: () => void this.tell({ run, live, event: 'ready' }),
        said: (comments) => void this.tell({ run, live, event: 'said', comments }, commentsText(comments)),
        failed: (problem) => void this.tell({ run, live, event: 'failed', problem: problemOf(problem) }, problem.unsent),
        debug: this.o.debug,
      });
      if (it) this.lives.set(live, it);
    },
    name: ({ live, chat }) => this.lives.get(live)?.name(String(chat)),
    end: ({ live, now }) => {
      this.lives.get(live)?.end(now === true);
      // Otherwise the user can still finish a comment, and if Antiphon starts again meanwhile, that ends too.
      if (now === true) this.lives.delete(live);
    },
  };

  private chosenOne(target: Pick<ShareTarget, 'kind' | 'id'>): ShareTarget {
    const chosen = this.chosen.get(keyOf(target));
    if (!chosen) throw new Error('the user has not chosen that');
    return chosen;
  }

  private asFar(look: Look, looks: Map<number, Look>): FarLook {
    const { label } = look;
    if (look.type === 'gone') return { type: 'gone', label };
    if (look.type === 'failed') return { type: 'failed', label, error: look.error };
    if (look.type === 'same') return { type: 'same', label, pointer: look.pointer };
    const n = ++this.last;
    looks.set(n, look);
    for (const old of looks.keys()) if (looks.size > MOST_LOOKS) looks.delete(old);
    return { type: 'picture', label, n, data: look.picture.data, pointer: look.pointer };
  }

  /** `text` is what the user has written, which must not get lost if nobody is there to hear it. */
  private async tell(event: FarEvent, text?: string): Promise<void> {
    try {
      if (await this.o.tell(event)) return;
      this.o.debug(`“${event.event}” was for an Antiphon that is gone`);
    } catch (err) {
      this.o.debug(`Antiphon did not hear “${event.event}”: ${errMessage(err)}`);
    }
    if (text) this.o.lost(text);
  }

  /** Nothing is shared any more, and nothing stays on the screen. */
  dispose(): void {
    for (const { share } of this.shares.values()) share.dispose();
    for (const live of this.lives.values()) live.end(true);
    this.shares.clear();
    this.lives.clear();
    this.chosen.clear();
  }
}
