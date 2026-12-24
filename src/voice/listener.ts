import { EventEmitter } from 'node:events';
import type { VoiceConfig } from '../config';
import { errMessage, sleep } from '../util';
import type { Duplex } from './duplex';
import { looksUnfinished } from './phrases';
import { Recorder, safeUnlink, stopFor, type Thresholds } from './recorder';
import { transcribe } from './transcriber';

export interface ListenerHost {
  config(): VoiceConfig;
  /** The conversation is on. */
  active(): boolean;
  /** Claude is talking right now. */
  speaking(): boolean;
  /** Claude is talking, and the microphone hears it. */
  audible(): boolean;
  /** The user started talking, maybe over Claude. */
  speechStarted(): void;
  /** It was nothing, so Claude can go on. */
  nothingSaid(): void;
  /** A recording is over, with or without speech in it. */
  recordingEnded(): void;
  /** Something was said and is about to be transcribed. */
  speechEnded(): void;
  heard(text: string): Promise<void>;
  changed(): void;
  fail(message: string): void;
  debug(message: string): void;
}

/** The microphone: records what you say, one turn at a time, and turns it into text. */
export class Listener {
  muted = false;
  /** Tap to talk: the user is talking right now. */
  tapping = false;
  transcribing = false;
  /** Hands-free: the user is talking right now. */
  hearing = false;
  /** When Claude last stopped talking. */
  lastSpeechEnd = 0;
  private readonly recorder = new Recorder();
  private thresholds: Thresholds = { start: '2%', stop: '1%' };
  /** Bumped on every start, so a loop from an earlier start exits instead of running twice. */
  private generation = 0;
  private readonly changes = new EventEmitter();

  constructor(
    private readonly host: ListenerHost,
    private readonly duplex: Duplex,
  ) {
    this.recorder.onDebug = duplex.onDebug = (m) => host.debug(m);
    duplex.onSpeech = () => {
      this.hearing = true;
      host.speechStarted();
      host.changed();
    };
  }

  start(): void {
    this.duplex.reset();
    void this.loop(++this.generation);
  }

  /** Looks again whether to listen; call it when anything may have changed. */
  wake(): void {
    if (!this.wantsDuplex()) this.duplex.stop(); // the microphone is really off
    this.changes.emit('change');
  }

  /** Throws away what is being recorded. */
  cancel(): void {
    this.duplex.cancelRecording();
    this.recorder.cancel();
  }

  /** Tap to talk: the turn is over, so send it. */
  finish(): void {
    this.tapping = false;
    this.recorder.finish();
  }

  dispose(): void {
    this.recorder.dispose();
    this.duplex.dispose();
  }

  /**
   * The duplex doesn't hear Claude, so the mic can stay open. Without it, the
   * mic is closed while Claude is speaking (and only then).
   */
  private canListen(): boolean {
    if (!this.host.active()) return false;
    if (this.host.config().micMode === 'tapToTalk') return this.tapping;
    if (this.muted) return false;
    return this.duplex.ready ? !this.host.audible() : !this.host.speaking();
  }

  private wantsDuplex(): boolean {
    const { bargeIn, micMode } = this.host.config();
    return bargeIn && micMode === 'handsFree' && this.host.active() && !this.muted;
  }

  private waitUntil(pred: () => boolean): Promise<void> {
    if (pred()) return Promise.resolve();
    return new Promise((resolve) => {
      const check = () => {
        if (pred()) {
          this.changes.off('change', check);
          resolve();
        }
      };
      this.changes.on('change', check);
    });
  }

  private async loop(gen: number): Promise<void> {
    const current = () => this.host.active() && gen === this.generation;
    let calibrated = false;

    while (current()) {
      await this.waitUntil(() => !current() || this.canListen());
      if (!current()) break;
      const tap = this.host.config().micMode === 'tapToTalk';

      if (this.wantsDuplex() && !this.duplex.ready) {
        if (await this.duplex.start()) this.host.debug('You can talk while Claude speaks.');
        else if (this.wantsDuplex()) this.host.debug('Echo cancellation is not available: the mic is closed while Claude speaks.');
        if (!this.wantsDuplex()) this.duplex.stop();
        if (!current()) break;
        if (!this.canListen()) continue;
      }
      const duplex = this.duplex.ready;

      // Only hands-free needs to tell speech from background noise.
      if (!tap && !duplex && !calibrated) {
        if (this.host.config().silenceThreshold === 'auto') {
          try {
            this.thresholds = await this.recorder.calibrate();
          } catch (err) {
            if (current()) this.host.fail(errMessage(err));
            return;
          }
        } else {
          const start = this.host.config().silenceThreshold;
          this.thresholds = { start, stop: stopFor(start) };
          this.host.debug(`Start at ${start}, stop below ${this.thresholds.stop} (from settings).`);
        }
        calibrated = true;
        continue;
      }

      // Let the room go quiet after Claude stops talking, so the mic doesn't hear the tail.
      if (!duplex && !tap) {
        const sinceSpeech = Date.now() - this.lastSpeechEnd;
        if (sinceSpeech < 400) await sleep(400 - sinceSpeech);
        if (!this.canListen()) continue;
      }

      this.host.changed();
      let text: string | null;
      try {
        text = await this.captureOnce(current, undefined, tap);
        // Sounds like you were mid-sentence: keep listening a little longer and join the pieces.
        for (let i = 0; !tap && text && i < 3 && current() && looksUnfinished(text); i++) {
          this.host.debug(`"${text}" sounds unfinished; waiting for the rest…`);
          const more = await this.captureOnce(current, 4000);
          if (!more) break;
          text = `${text} ${more}`;
        }
      } catch (err) {
        if (current()) this.host.fail(errMessage(err));
        break;
      }
      if (text === '') this.host.debug('Heard a sound, but Whisper found no words in it.');
      if (text && current()) await this.host.heard(text);
      else this.host.nothingSaid();
    }
  }

  /**
   * Records one utterance and transcribes it. Resolves with the text ('' if
   * Whisper found no words), or null if nothing was recorded.
   */
  private async captureOnce(
    current: () => boolean,
    startTimeoutMs?: number,
    tap = false,
  ): Promise<string | null> {
    let file: string | null;
    try {
      const { silenceSeconds, silenceThreshold } = this.host.config();
      const fixed = /^([0-9.]+)%$/.exec(silenceThreshold.trim());
      file =
        this.duplex.ready && !tap
          ? await this.duplex.record({ silenceSeconds, timeoutMs: startTimeoutMs, start: fixed ? Number(fixed[1]) / 100 : undefined })
          : await this.recorder.record(
              tap
                ? { manual: true, wanted: () => this.tapping }
                : { silenceSeconds, startThreshold: this.thresholds.start, stopThreshold: this.thresholds.stop, startTimeoutMs },
            );
    } finally {
      this.hearing = false;
      if (tap) this.tapping = false; // also when the maximum length was reached
    }
    this.host.recordingEnded();
    this.host.changed();
    if (!file) return null;
    if (!current()) {
      safeUnlink(file);
      return null;
    }
    this.host.speechEnded();
    this.host.debug('Heard you; transcribing…');
    this.transcribing = true;
    this.host.changed();
    try {
      return await transcribe(file, this.host.config().whisperModel, this.host.config().language);
    } finally {
      this.transcribing = false;
      safeUnlink(file);
      this.host.changed();
    }
  }
}
