import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import { host } from '../../host';
import { tr } from '../../i18n';
import { errMessage } from '../../util';
import { NoComments, type LiveComments, type LiveOptions, type OverlayTexts } from '../commentHelper';
import { wholeComments } from '../comments';
import type { Look, ShareTarget } from '../screenShare';
import type { Shares, UserScreen } from '../userScreen';
import { FAR_VERSION, type FarAnswer, type FarCalls, type FarEvent, type FarLook, type FarProblem, type FarQuestion, type FarTarget } from './messages';

/** So long a picture may take, from the user's Mac. Longer, and the Mac sleeps or the connection is gone, and a message mustn't wait for that. */
const LOOK_MS = 15_000;

/** So long VS Code may take to start it, once it is installed. */
const START_MS = 10_000;

/** Antiphon Screen isn't installed on the user's Mac. */
export class NoEyes extends Error {}

export interface FarOptions {
  /** Asks Antiphon Screen. Fails with `NoEyes` if it isn't there. */
  ask(question: FarQuestion): PromiseLike<unknown>;
  /** Installs it on the user's Mac. */
  install(): PromiseLike<void>;
  debug(text: string): void;
  /** Instead of `LOOK_MS`, for the tests. */
  lookMs?: number;
  /** Instead of `START_MS`, for the tests. */
  startMs?: number;
}

const toProblem = ({ why, detail, unsent }: FarProblem) => new NoComments(why, detail, unsent);

/** The user's screen, which is on another computer than this. */
export class FarScreen implements UserScreen {
  private readonly run = randomUUID();
  private readonly lives = new Map<number, LiveOptions>();
  /** Who waits for comments on the frozen screen. */
  private readonly asks = new Map<number, (comments: unknown) => void>();
  private last = 0;

  constructor(private readonly o: FarOptions) {}

  /** Antiphon has started here, or Antiphon Screen there. Without it, nothing happens until the user wants something of it. */
  hello(): void {
    this.ask('hello', {}).catch((err: unknown) => !(err instanceof NoEyes) && this.o.debug(`Antiphon Screen: ${errMessage(err)}`));
  }

  private async ask<K extends keyof FarCalls>(what: K, about: Parameters<FarCalls[K]>[0]): Promise<ReturnType<FarCalls[K]>> {
    const answer = (await this.o.ask({ version: FAR_VERSION, run: this.run, what, with: about })) as FarAnswer | undefined;
    if (answer && 'no' in answer)
      throw new Error(answer.no === 'version' ? tr('Antiphon and Antiphon Screen are from different versions. Update both extensions, and reload the window.') : answer.why);
    return answer?.value as ReturnType<FarCalls[K]>;
  }

  /** For what has no answer. */
  private tell<K extends keyof FarCalls>(what: K, about: Parameters<FarCalls[K]>[0]): void {
    this.ask(what, about).catch((err: unknown) => this.o.debug(`Antiphon Screen, ${what}: ${errMessage(err)}`));
  }

  /** For what the user wants just now: if Antiphon Screen is missing, they can install it, and it goes on. Undefined if they don't. */
  private async wanted<K extends keyof FarCalls>(what: K, about: Parameters<FarCalls[K]>[0]): Promise<ReturnType<FarCalls[K]> | undefined> {
    try {
      return await this.ask(what, about);
    } catch (err) {
      if (!(err instanceof NoEyes)) throw err;
    }
    const install = tr('Install');
    const text = tr(
      'Antiphon runs on the computer that this window is connected to, and your screen is on your Mac. To show it to your agent, Antiphon needs a small extension there: Antiphon Screen. It needs a Mac with Apple silicon.',
    );
    if ((await host().tell('info', text, install)) !== install) return undefined;
    await this.o.install();
    // VS Code starts it a moment later.
    for (const end = Date.now() + (this.o.startMs ?? START_MS); ; await new Promise((r) => setTimeout(r, 200))) {
      try {
        return await this.ask(what, about);
      } catch (err) {
        if (!(err instanceof NoEyes)) throw err;
        if (Date.now() > end) throw new Error(tr('Antiphon Screen is not running on your Mac yet. Reload the window, and try again.'));
      }
    }
  }

  /** What Antiphon Screen says by itself. False if it was for one that isn't there any more. */
  heard(e: FarEvent): boolean {
    if (e.event === 'here') this.hello();
    if (e.event === 'here') return true;
    if (e.event === 'commented') {
      const take = e.run === this.run ? this.asks.get(e.ask) : undefined;
      take?.(e.comments);
      return !!take;
    }
    const live = e.run === this.run && this.lives.get(e.live);
    if (!live) return false;
    if (e.event === 'ready') live.ready();
    if (e.event === 'failed') live.failed(toProblem(e.problem));
    if (e.event !== 'said') return true;
    const comments = wholeComments(e.comments);
    if (comments) live.said(comments);
    else live.failed(new NoComments('failed', 'something else than comments arrived'));
    return true;
  }

  share(): Shares {
    const share = ++this.last;
    return new FarShare({
      tell: (what, more) => this.tell(what, { share, ...more } as never),
      look: () => this.ask('look', { share }),
      lookMs: this.o.lookMs ?? LOOK_MS,
    });
  }

  choose(): Promise<FarTarget | 'denied' | undefined> {
    return this.wanted('choose', {});
  }

  async picture(file: string): Promise<boolean | undefined> {
    const picture = await this.wanted('picture', {});
    if (!picture) return undefined;
    if (picture === 'denied') return false;
    await fs.promises.writeFile(file, Buffer.from(picture.data, 'base64'), { mode: 0o600 });
    return true;
  }

  async comments(o: { chat: string; texts: Partial<OverlayTexts> }): Promise<ScreenComments | undefined> {
    const ask = ++this.last;
    let got: unknown;
    this.asks.set(ask, (comments) => (got = comments));
    try {
      const answer = await this.wanted('comments', { ask, chat: o.chat, texts: o.texts });
      if (answer?.problem) throw toProblem(answer.problem);
    } finally {
      this.asks.delete(ask);
    }
    if (!got) return undefined;
    const comments = wholeComments(got);
    if (!comments) throw new NoComments('failed', 'something else than comments arrived');
    return comments;
  }

  live(o: LiveOptions): LiveComments {
    const live = ++this.last;
    this.lives.set(live, o);
    this.ask('live', { live, target: { kind: o.target.kind, id: o.target.id }, chat: o.chat, texts: o.texts }).catch((err: unknown) => o.failed(new NoComments('failed', errMessage(err))));
    return {
      name: (chat) => this.tell('name', { live, chat }),
      // The user can still finish a comment, so it stays in the list. There are only a few in the life of a window.
      end: (now = false) => {
        this.tell('end', { live, now });
        if (now) this.lives.delete(live);
      },
    };
  }
}

interface FarShareOptions {
  tell(what: 'start' | 'sent' | 'forget' | 'stop', more?: object): void;
  look(): Promise<FarLook | undefined>;
  lookMs: number;
}

/** The far side takes the pictures and compares them. This one only knows what is shared. */
class FarShare implements Shares {
  private shared: ShareTarget | undefined;
  /** Which look each picture came from. */
  private readonly numbers = new WeakMap<Look, number>();

  constructor(private readonly o: FarShareOptions) {}

  get target(): ShareTarget | undefined {
    return this.shared;
  }

  start(target: ShareTarget): void {
    this.shared = target;
    this.o.tell('start', { target: { kind: target.kind, id: target.id } });
  }

  stop(): void {
    if (!this.shared) return;
    this.shared = undefined;
    this.o.tell('stop');
  }

  forget(): void {
    if (this.shared) this.o.tell('forget');
  }

  sent(look: Look): void {
    const n = this.numbers.get(look);
    if (n !== undefined && this.shared === look.target) this.o.tell('sent', { n });
  }

  async look(): Promise<Look | undefined> {
    const target = this.shared;
    if (!target) return undefined;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('your Mac does not answer')), this.o.lookMs);
    });
    let look: Look | undefined;
    try {
      const far = await Promise.race([this.o.look(), late]);
      // The Mac's side was started again, and knows nothing of it. So the user must not go on thinking that it is shared.
      look = far ? this.asLook(far, target) : { type: 'gone', target, label: target.label };
    } catch (err) {
      look = { type: 'failed', target, label: target.label, error: errMessage(err) };
    } finally {
      clearTimeout(timer);
    }
    return this.shared === target ? look : undefined;
  }

  private asLook(far: FarLook, target: ShareTarget): Look {
    if (far.type !== 'picture') return { ...far, target };
    const { n, data, label, pointer } = far;
    // The small copy for comparing stays over there.
    const look: Look = { type: 'picture', target, label, pointer, picture: { mediaType: 'image/jpeg', data }, thumb: { width: 0, height: 0, grey: new Uint8Array() } };
    this.numbers.set(look, n);
    return look;
  }

  dispose(): void {
    this.stop();
  }
}
