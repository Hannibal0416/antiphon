import type { MicMode } from '../types';

// A chat can run on another laptop than the one where its user sits and talks. The microphone, Whisper and the voices are
// then with the user (the ears), and the chat is far from them. Only words and signals go over, never a sound.

/** What the chat wants of the ears. One line of them is for one conversation, from when it begins to listen until it stops. */
export type EarsCommand =
  /**
   * How it is now. `tap`: the user talks since they pressed the microphone for the so manieth time. 0 = not now.
   * `asks`: the question that the user sees, by its number. 0 = none.
   */
  | { does: 'listen'; active: boolean; muted: boolean; tap: number; micMode: MicMode; asks: number }
  /** Throws away what is being recorded. */
  | { does: 'drop' }
  /** Tap to talk: the user has said all. */
  | { does: 'finish' }
  /** The next sentence to speak. They count from 1. */
  | { does: 'say'; n: number; text: string }
  /** It says no more. `after`: see `goOn`. */
  | { does: 'hush'; after: number }
  /** It goes on speaking where the user talked over it. `after` = when they did that last, as far as the chat knows. */
  | { does: 'goOn'; after: number }
  /** It has dealt with what was heard, so the ears may listen again. */
  | { does: 'took'; id: number }
  | { does: 'end' };

/** What the user is shown about their microphone. `ready`: they have to tap it to talk. */
export type MicState = 'off' | 'muted' | 'ready' | 'on';

/** What happens at the ears. */
export type EarsEvent =
  | { says: 'state'; hearing: boolean; transcribing: boolean }
  /** The user talks. `over` = what was being spoken, which the ears have stopped already. They count from 1. */
  | { says: 'started'; n: number; over: string }
  | { says: 'nothing' }
  /** A recording is over. `tap` and `asks`: see `listen`. A question that was still on its way then can't be what the user answers. */
  | { says: 'recorded'; tap: number; asks: number }
  /** Something was said, and is turned into text now. */
  | { says: 'ended' }
  | { says: 'heard'; id: number; text: string }
  /** All is spoken, up to this sentence. */
  | { says: 'idle'; n: number }
  /** It can't listen. */
  | { says: 'fail'; text: string }
  /** It can't speak. */
  | { says: 'problem'; text: string }
  | { says: 'debug'; text: string }
  /** There are no ears any more, such as after a break. */
  | { says: 'gone'; why: string };
