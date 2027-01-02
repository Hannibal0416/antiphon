import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { errMessage } from '../../util';
import { NoComments, type LiveComments, type OverlayTexts } from '../commentHelper';
import { commentsText } from '../comments';
import type { Look, ShareTarget } from '../screenShare';
import { nearScreen, type Shares, type UserScreen } from '../userScreen';
import { FAR_VERSION, type FarAnswer, type FarCalls, type FarEvent, type FarLook, type FarProblem, type FarQuestion } from './messages';

/** So long Antiphon may take to say that it has what the user wrote. Longer, and the connection is gone. */
const HEARS_MS = 15_000;
/** Pictures whose message may still be sent. */
const MOST_LOOKS = 5;

export interface EyesOptions {
  tell(event: FarEvent): PromiseLike<unknown>;
  /** The user is in this window, so its picture is the one that they mean. */
  isInFront(): boolean;
  /** The words on the overlay. Not from the other computer, which could give a button the name of another one. */
  texts(): OverlayTexts;
  /** Antiphon runs over there now. Only then the keys for comments are of use. */
  begun(): void;
  /** What the other computer sees now, for a sign on the Mac. Only this side can be sure of it. */
  sees(labels: string[]): void;
  /** The other computer has got a picture of this window. */
  pictured(): void;
  /** The user has written this, and Antiphon didn't say that it has it. */
  lost(text: string): void;
  debug(text: string): void;
  screen?: UserScreen;
  /** Instead of `HEARS_MS`, for the tests. */
  hearsMs?: number;
}

const problemOf = (err: NoComments): FarProblem => ({ why: err.why, detail: err.message, ...(err.unsent && { unsent: err.unsent }) });
const keyOf = ({ kind, id }: Pick<ShareTarget, 'kind' | 'id'>) => `${kind} ${id}`;

/**
 * Antiphon Screen's side: it does on the user's Mac what Antiphon wants of the screen. Antiphon over there
 * sees only what the user has chosen here in a list, the window they are in, and what they send from the overlay. This guards
 * against mistakes, and not against a computer that somebody took over: VS Code lets every extension there run its commands, also
 * the one that chooses in a list.
 */
export class Eyes {
  private run: string | undefined;
  private readonly screen: UserScreen;
  /** What the user has chosen since Antiphon started. */
  private readonly chosen = new Map<string, ShareTarget>();
  private readonly shares = new Map<number, { share: Shares; looks: Map<number, Look> }>();
  private readonly lives = new Map<number, LiveComments>();
  /** Those of them that point at something shared. */
  private readonly pointing = new WeakSet<LiveComments>();
  /** Those that only froze the screen for an Antiphon that was started again. A picture may still wait there. */
  private readonly ending = new Set<LiveComments>();
  private last = 0;
  /** A press of the shortcut got no answer in time. What it wanted may still arrive, but nobody waits for a frozen screen then. */
  isLate = false;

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
      const chosen = this.chosenOne(target);
      const before = it.share.target;
      it.looks.clear();
      it.share.start(chosen);
      this.shares.set(share, it);
      this.over(before);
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
      const it = this.shares.get(share);
      const before = it?.share.target;
      it?.share.dispose();
      this.shares.delete(share);
      this.over(before);
    },
    picture: async () => {
      if (!this.o.isInFront()) throw new Error('go to this window first');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-picture-'));
      try {
        const file = path.join(dir, 'window.png');
        if (!(await this.screen.picture(file))) return 'denied';
        // All windows of VS Code are one app for macOS, which takes the one in front. The user can have gone to another project meanwhile.
        if (!this.o.isInFront()) throw new Error('go to this window first');
        this.o.pictured();
        return { data: fs.readFileSync(file, 'base64') };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    live: ({ live, target, chat }) => {
      if (this.lives.has(live)) return;
      const chosen = target && this.chosenOne(target);
      const { run } = this;
      const it = this.screen.live({
        target: chosen && { kind: chosen.kind, id: chosen.id },
        chat: String(chat),
        texts: this.o.texts(),
        ready: () => void this.tell({ run, live, event: 'ready' }),
        said: (comments) => void this.tell({ run, live, event: 'said', comments }, commentsText(comments)),
        failed: (problem) => void this.tell({ run, live, event: 'failed', problem: problemOf(problem) }, problem.unsent),
        debug: this.o.debug,
      });
      if (!it) return;
      this.lives.set(live, it);
      if (target) this.pointing.add(it);
    },
    freeze: async ({ live }) => {
      if (this.isLate) throw new Error('the shortcut was pressed too long ago');
      const it = this.lives.get(live);
      // There is none without the helper.
      if (!it) return { problem: problemOf(new NoComments('missing')) };
      const { run } = this;
      try {
        await it.freeze();
        return {};
      } catch (err) {
        if (!(err instanceof NoComments)) throw err;
        // Antiphon was started again meanwhile, and the one that asked is gone.
        if (run !== this.run && err.unsent) this.o.lost(err.unsent);
        return { problem: problemOf(err) };
      }
    },
    name: ({ live, chat }) => this.lives.get(live)?.name(String(chat)),
    end: ({ live, now }) => {
      if (now === true) return this.endNow(live);
      // The user can still finish a comment, and if Antiphon starts again meanwhile, that ends too.
      this.lives.get(live)?.end();
    },
  };

  /** The user's own way to end it, at the Mac. */
  stopSharing(): void {
    for (const share of [...this.shares.keys()]) void this.does.stop({ share });
    for (const live of this.lives.values()) live.end();
  }

  /** The chat is gone, or all of Antiphon. What the user is writing would be for nobody. */
  private endNow(live: number): void {
    const unsent = this.lives.get(live)?.end(true);
    this.lives.delete(live);
    if (unsent) this.o.lost(unsent);
  }

  /** This isn't shared by this one any more. What nobody shares now has to be chosen again. */
  private over(target: ShareTarget | undefined): void {
    const shared = [...this.shares.values()].flatMap((s) => s.share.target ?? []);
    if (target && !shared.some((t) => keyOf(t) === keyOf(target))) this.chosen.delete(keyOf(target));
    this.o.sees(shared.map((t) => t.label));
  }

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
    let timer: NodeJS.Timeout | undefined;
    // Without a connection, VS Code neither answers nor fails.
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('it does not answer')), this.o.hearsMs ?? HEARS_MS);
    });
    try {
      if (await Promise.race([this.o.tell(event), late])) return;
      this.o.debug(`“${event.event}” was for an Antiphon that is gone`);
    } catch (err) {
      this.o.debug(`Antiphon did not hear “${event.event}”: ${errMessage(err)}`);
    } finally {
      clearTimeout(timer);
    }
    if (text) this.o.lost(text);
  }

  /**
   * Nothing is shared any more. What only froze the screen stays until the user is done, because they may be writing, unless the
   * window of the Mac is closing.
   */
  dispose(isClosing = false): void {
    for (const { share } of this.shares.values()) share.dispose();
    for (const [live, it] of this.lives) {
      if (isClosing || this.pointing.has(it)) this.endNow(live);
      else {
        it.end();
        this.ending.add(it);
      }
    }
    this.lives.clear();
    if (isClosing) {
      for (const it of this.ending) {
        const unsent = it.end(true);
        if (unsent) this.o.lost(unsent);
      }
      this.ending.clear();
    }
    this.shares.clear();
    this.chosen.clear();
    this.o.sees([]);
  }
}
