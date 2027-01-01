import type { EarsCommand, EarsEvent } from '@antiphon/shared/voice/ears';
import { host } from '../host';
import { Duplex } from './duplex';
import { farVoice } from './far/farVoice';
import { Listener, type ListenerHost } from './listener';
import { Speaker } from './speaker';

/** What a conversation tells its voice, and hears from it. */
export interface VoiceHost extends Omit<ListenerHost, 'speaking' | 'audible'> {
  /** It can't speak. */
  problem(message: string): void;
}

/** The same, if its user may sit at another laptop, and hears what it asks a moment later. */
export interface ChatHost extends VoiceHost {
  /** What the user is asked now, by its number. 0 = nothing. */
  asks(): number;
  /** `about`: what they were asked when they had said it, as far as they knew. Without it, what they are asked now. */
  recordingEnded(about?: number): void;
}

/** The microphone and the voice of one conversation. */
export interface Voice {
  listener: Pick<Listener, 'muted' | 'tapping' | 'hearing' | 'transcribing' | 'start' | 'wake' | 'cancel' | 'finish' | 'dispose'>;
  speaker: Pick<Speaker, 'canSpeak' | 'speaking' | 'words' | 'setOptions' | 'enqueue' | 'hold' | 'release' | 'cancel' | 'dispose'>;
}

/** The ears of a user who sits at another laptop. See `EarsCommand`. */
export interface UserVoice {
  /** Whether the user can talk there now. Asks them for what is missing. */
  ready(): Promise<boolean>;
  /** One line for one conversation, until the command `end`. */
  open(heard: (event: EarsEvent) => void): (command: EarsCommand) => void;
  /** Lets them choose the voice that speaks. */
  choose(): Promise<void>;
}

/** Those of this computer. */
export function nearVoice(talk: VoiceHost): Voice {
  const duplex = new Duplex();
  const { voice, speechRate } = talk.config();
  const speaker = new Speaker({ voice, rate: speechRate }, duplex);
  const listener = new Listener({ ...talk, speaking: () => speaker.speaking, audible: () => speaker.audible }, duplex);
  speaker.on('idle', () => {
    listener.lastSpeechEnd = Date.now();
    talk.changed();
  });
  speaker.on('busy', () => {
    // Close the mic before Claude starts talking, unless it can't hear that.
    if (!duplex.ready && !listener.tapping) listener.cancel();
    talk.changed();
  });
  speaker.on('error', (err: Error) => talk.problem(err.message));
  return { speaker, listener };
}

/** Usually those of this computer. For a project that is used from another laptop, the user and their microphone are there. */
export function userVoice(talk: ChatHost): Voice {
  const far = host().farVoice;
  return far ? farVoice(far, talk) : nearVoice(talk);
}
