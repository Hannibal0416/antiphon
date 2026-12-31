import type { ScreenComments } from '@antiphon/shared/screen/comments';
import type { OverlayTexts, Problem } from '../commentHelper';
import type { Pointer, ShareTarget } from '../screenShare';

/**
 * With VS Code connected to another computer, such as a Linux VM over SSH, Antiphon runs there, next to the project and the
 * agents. The user's screen is on their Mac. There, a small extension of its own, Antiphon Screen, does what needs that
 * screen (`eyes.ts`), and Antiphon asks it (`farScreen.ts`). Both sides talk through commands of VS Code, which take plain
 * data between the two computers. Pictures are in it as base64: the path of a file on the Mac would mean nothing over there.
 */

/** Raise it when one side couldn't understand the other any more. The user updates them one by one. */
export const FAR_VERSION = 1;

/** The command of Antiphon Screen. */
export const ASK = 'antiphon-screen.ask';
/** The command with which it tells Antiphon what happens. */
export const TELL = 'antiphon.fromScreen';

/** What the user chose, with only what the other side needs. */
export type FarTarget = Pick<ShareTarget, 'kind' | 'id' | 'label' | 'bounds'>;

export type FarLook = { label: string } & (
  { type: 'picture'; /** Which look it was, for `sent`. */ n: number; data: string; pointer?: Pointer } | { type: 'same'; pointer?: Pointer } | { type: 'gone' } | { type: 'failed'; error: string }
);

export interface FarProblem {
  why: Problem;
  detail: string;
  unsent?: string;
}

/** What Antiphon asks for. `share` and `live` are numbers that it gives them. */
export interface FarCalls {
  /** Antiphon has started in this window. It wants nothing yet, but the keys for comments may work now. */
  hello(o: object): void;
  choose(o: object): FarTarget | 'denied' | undefined;
  /** Only what the user chose there can be shared. */
  start(o: { share: number; target: Pick<ShareTarget, 'kind' | 'id'> }): void;
  look(o: { share: number }): FarLook | undefined;
  sent(o: { share: number; n: number }): void;
  forget(o: { share: number }): void;
  stop(o: { share: number }): void;
  /** The window that the user is in, as a PNG. */
  picture(o: object): { data: string } | 'denied';
  /** Ends when the overlay is gone. What the user has written comes before that, as `commented`. `ask` is a number too. */
  comments(o: { ask: number; chat: string; texts: Partial<OverlayTexts> }): { problem?: FarProblem };
  live(o: { live: number; target: Pick<ShareTarget, 'kind' | 'id'>; chat: string; texts: Partial<OverlayTexts> }): void;
  name(o: { live: number; chat: string }): void;
  end(o: { live: number; now: boolean }): void;
}

export interface FarQuestion<K extends keyof FarCalls = keyof FarCalls> {
  version: number;
  /** One start of Antiphon. What another one had begun is over. */
  run: string;
  what: K;
  with: Parameters<FarCalls[K]>[0];
}

/** An error doesn't get from one side to the other as it is, so it goes in words. */
export type FarAnswer = { value?: unknown } | { no: 'version' } | { no: 'failed'; why: string };

export type FarEvent =
  /** Antiphon Screen has just started, and Antiphon should say hello. */
  | { event: 'here' }
  /** For the start of Antiphon that began it. `TELL` answers false if that is over. */
  | { event: 'commented'; run: string | undefined; ask: number; comments: ScreenComments }
  | ({ run: string | undefined; live: number } & ({ event: 'ready' } | { event: 'said'; comments: ScreenComments } | { event: 'failed'; problem: FarProblem }));
