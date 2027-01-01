import type { EarsCommand, EarsEvent, MicState } from '@antiphon/shared/voice/ears';
import { readConfig, type VoiceConfig } from '../../config';
import { nearVoice, type Voice, type VoiceHost } from '../userVoice';

/** So much is never spoken in one piece. */
const LONGEST = 10_000;

/**
 * The microphone and the voice of this laptop, for one conversation on another one. All that has to be fast happens here, as in
 * a conversation of this laptop: the voice falls silent as soon as the user talks. What was heard goes over, and what to say
 * about it comes back. `farVoice()` is the other side, and could be taken over, so it chooses nothing here but when to listen.
 */
export class Ears {
  private active = false;
  private micMode: VoiceConfig['micMode'] = 'handsFree';
  private tap = 0;
  private asks = 0;
  private sentence = 0;
  private speeches = 0;
  private heardOnes = 0;
  /** Waits until the other side has dealt with what was heard. */
  private took: { id: number; go(): void } | undefined;
  private told = '';
  private mic: MicState = 'off';
  private readonly voice: Voice;

  constructor(
    private readonly tell: (event: EarsEvent) => void,
    /** For the sign that the microphone is on, which this laptop shows by itself. */
    private readonly micIs: (state: MicState) => void,
    make: (host: VoiceHost) => Voice = nearVoice,
  ) {
    this.voice = make({
      config: () => this.config,
      active: () => this.active,
      speechStarted: () => {
        const { speaker } = this.voice;
        tell({ says: 'started', n: ++this.speeches, over: speaker.speaking ? speaker.words : '' });
        speaker.hold();
      },
      nothingSaid: () => tell({ says: 'nothing' }),
      recordingEnded: () => {
        this.changed();
        tell({ says: 'recorded', tap: this.tap, asks: this.asks });
      },
      speechEnded: () => tell({ says: 'ended' }),
      heard: (text) =>
        new Promise((go) => {
          this.took = { id: ++this.heardOnes, go };
          tell({ says: 'heard', id: this.heardOnes, text });
        }),
      changed: () => this.changed(),
      fail: (text) => {
        this.active = false;
        tell({ says: 'fail', text });
        this.changed();
      },
      problem: (text) => tell({ says: 'problem', text }),
      debug: (text) => tell({ says: 'debug', text }),
    });
  }

  /** The voice and the rest are as the user set them here. */
  private get config(): VoiceConfig {
    return { ...readConfig(), micMode: this.micMode };
  }

  receive(command: EarsCommand): void {
    const { listener, speaker } = this.voice;
    switch (command.does) {
      case 'listen': {
        const begins = command.active === true && !this.active;
        this.active = command.active === true;
        this.asks = command.asks;
        this.micMode = command.micMode === 'tapToTalk' ? 'tapToTalk' : 'handsFree';
        listener.muted = command.muted === true;
        // One that has just ended by itself doesn't begin again.
        if (command.tap && command.tap !== this.tap) {
          this.tap = command.tap;
          listener.tapping = true;
        } else if (!command.tap) listener.tapping = false;
        if (!this.active || listener.muted) listener.cancel();
        if (begins) listener.start();
        return this.changed();
      }
      case 'drop':
        return listener.cancel();
      case 'finish':
        return listener.finish();
      case 'say': {
        this.sentence = command.n;
        const { voice, speechRate: rate } = this.config;
        speaker.setOptions({ voice, rate });
        speaker.enqueue(String(command.text).slice(0, LONGEST));
        return this.changed();
      }
      case 'hush':
        speaker.cancel();
        // What comes next waits too, if the user talks already.
        if (command.after < this.speeches && listener.hearing) speaker.hold();
        return;
      case 'goOn':
        // The user has begun to talk again since that was said.
        return command.after >= this.speeches ? speaker.release() : undefined;
      case 'took':
        if (this.took?.id !== command.id) return;
        this.took.go();
        this.took = undefined;
        return;
      case 'end':
        return this.end();
    }
  }

  /** The microphone is off from here on. */
  end(): void {
    this.active = false;
    this.voice.listener.tapping = false;
    this.voice.listener.cancel();
    this.took?.go();
    this.voice.listener.dispose();
    this.voice.speaker.dispose();
    this.changed();
  }

  private changed(): void {
    // While the voice is made, there is nothing to say yet.
    if (!this.voice) return;
    const { listener, speaker } = this.voice;
    const { hearing, transcribing } = listener;
    const now = JSON.stringify([hearing, transcribing]);
    if (now !== this.told) {
      this.told = now;
      this.tell({ says: 'state', hearing, transcribing });
    }
    if (!speaker.speaking && this.sentence) {
      this.tell({ says: 'idle', n: this.sentence });
      this.sentence = 0;
    }
    const mic: MicState = !this.active ? 'off' : this.micMode === 'tapToTalk' ? (listener.tapping ? 'on' : 'ready') : listener.muted ? 'muted' : 'on';
    if (mic !== this.mic) this.micIs((this.mic = mic));
    listener.wake();
  }
}
