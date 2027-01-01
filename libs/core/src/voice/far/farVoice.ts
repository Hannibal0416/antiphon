import type { EarsCommand, EarsEvent } from '@antiphon/shared/voice/ears';
import type { ChatHost, UserVoice, Voice } from '../userVoice';

/**
 * The voice of a conversation whose user sits at another laptop. It has to answer at once what happens there, such as whether
 * it speaks, so it keeps what it knows, and counts what is on its way. `Ears` is the other side.
 */
export function farVoice(ears: UserVoice, host: ChatHost): Voice {
  /** To the ears, as long as the conversation listens or still speaks. */
  let line: ((command: EarsCommand) => void) | undefined;
  let told = '';
  /** Sentences that were not spoken to the end yet. */
  let waiting: number[] = [];
  let sentences = 0;
  let taps = 0;
  /** How often the user has begun to talk, and over what the last time. */
  let started = 0;
  let over = '';
  let muted = false;
  let tapping = false;
  let state = { hearing: false, transcribing: false };

  function begin(): void {
    if (!line) {
      const opened = ears.open((event) => line === opened && heard(event));
      line = opened;
    }
    tell();
  }

  /** How it is now, if that is new. Once it neither listens nor speaks, the ears can go. */
  function tell(): void {
    if (!line) return;
    const active = host.active();
    if (!active && !waiting.length) return end();
    const now: EarsCommand = { does: 'listen', active, muted, tap: tapping ? taps : 0, micMode: host.config().micMode, asks: host.asks() };
    if (JSON.stringify(now) === told) return;
    told = JSON.stringify(now);
    line(now);
  }

  function end(): void {
    const ended = line;
    line = undefined;
    told = '';
    waiting = [];
    started = 0;
    tapping = false;
    state = { hearing: false, transcribing: false };
    ended?.({ does: 'end' });
  }

  function heard(event: EarsEvent): void {
    switch (event.says) {
      case 'state':
        state = { hearing: event.hearing, transcribing: event.transcribing };
        return host.changed();
      case 'started':
        started = event.n;
        over = event.over;
        return host.speechStarted();
      case 'nothing':
        return host.nothingSaid();
      case 'recorded':
        // It may have been pressed again since.
        if (event.tap === taps) tapping = false;
        host.recordingEnded(event.asks);
        return host.changed();
      case 'ended':
        return host.speechEnded();
      case 'heard': {
        const to = line;
        const work = host.active() ? host.heard(event.text) : Promise.resolve();
        return void work.catch((err: Error) => host.fail(err.message)).then(() => line === to && to?.({ does: 'took', id: event.id }));
      }
      case 'idle':
        waiting = waiting.filter((n) => n > event.n);
        return waiting.length ? undefined : host.changed();
      case 'fail':
        return host.fail(event.text);
      case 'problem':
        return host.problem(event.text);
      case 'debug':
        return host.debug(event.text);
      case 'gone':
        line = undefined;
        end();
        return host.active() ? host.fail(event.why) : host.changed();
    }
  }

  return {
    listener: {
      get muted() {
        return muted;
      },
      set muted(is) {
        muted = is;
      },
      get tapping() {
        return tapping;
      },
      set tapping(is) {
        if (is && !tapping) taps++;
        tapping = is;
      },
      get hearing() {
        return state.hearing;
      },
      get transcribing() {
        return state.transcribing;
      },
      start: begin,
      wake: tell,
      cancel() {
        // First whether it may listen again, or it would do that at once.
        tell();
        line?.({ does: 'drop' });
      },
      finish() {
        tapping = false;
        line?.({ does: 'finish' });
      },
      dispose: end,
    },
    speaker: {
      // The voice is with the user only while they talk.
      get canSpeak() {
        return !!line;
      },
      get speaking() {
        return waiting.length > 0;
      },
      get words() {
        return over;
      },
      // They are settings of the user, which the ears know.
      setOptions() {},
      enqueue(text) {
        if (!line || !text.trim()) return;
        waiting.push(++sentences);
        line({ does: 'say', n: sentences, text });
        if (waiting.length === 1) host.changed();
      },
      // The ears did that as soon as they heard the user.
      hold() {},
      release: () => line?.({ does: 'goOn', after: started }),
      cancel() {
        waiting = [];
        line?.({ does: 'hush', after: started });
        host.changed();
      },
      dispose: end,
    },
  };
}
