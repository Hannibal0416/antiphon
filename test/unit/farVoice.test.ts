import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { MicMode } from '@antiphon/shared/types';
import type { EarsCommand, EarsEvent, MicState } from '@antiphon/shared/voice/ears';
import { Ears } from '@antiphon/core/voice/far/ears';
import { farVoice } from '@antiphon/core/voice/far/farVoice';
import { Speaker } from '@antiphon/core/voice/speaker';
import type { Voice, VoiceHost } from '@antiphon/core/voice/userVoice';
import { otherApp } from '../helpers/app';

// A conversation on one laptop, and the microphone and the voice of its user on another one. What goes between them waits here
// until the test passes it on, as on a slow connection.

const tick = () => new Promise((r) => setImmediate(r));

function farApart(t: TestContext) {
  otherApp(t);
  const toEars: EarsCommand[] = [];
  const back: EarsEvent[] = [];
  /** All that went over. */
  const went: EarsCommand[] = [];
  const mics: MicState[] = [];
  const did: string[] = [];
  let ears: Ears | undefined;
  let hears: ((event: EarsEvent) => void) | undefined;
  /** The user's side: what the microphone does, and what is being spoken. */
  let near = undefined as unknown as VoiceHost;
  const listener: Voice['listener'] = {
    muted: false,
    tapping: false,
    hearing: false as boolean,
    transcribing: false as boolean,
    start: () => void did.push('start'),
    wake() {},
    cancel: () => void did.push('cancel'),
    finish: () => ((listener.tapping = false), void did.push('finish')),
    dispose: () => void did.push('dispose'),
  };
  const playing: ((done: boolean) => void)[] = [];
  const sounds: string[] = [];
  const duplex = {
    ready: true,
    play: () => new Promise<boolean>((done) => void playing.push(done)),
    pause: () => void sounds.push('pause'),
    resume: () => void sounds.push('resume'),
    stopPlaying: () => void playing.splice(0).forEach((done) => done(true)),
  };
  const speaker = new Speaker({ voice: '', rate: 190 }, duplex);
  // Without `say`: each sentence is a file at once.
  (speaker as any).render = async (sentence: string) => (sounds.push(sentence), `/none/${sentence}`);
  const open = () =>
    new Ears(
      (event) => back.push(structuredClone(event)),
      (mic) => mics.push(mic),
      (host) => {
        near = host;
        speaker.on('idle', () => host.changed());
        speaker.on('busy', () => host.changed());
        return { listener, speaker };
      },
    );
  // The conversation.
  const its = {
    active: false,
    micMode: 'handsFree' as MicMode,
    asks: 0,
    said: [] as string[],
    about: [] as (number | undefined)[],
    failed: [] as string[],
    wait: undefined as Promise<void> | undefined,
  };
  const voice = farVoice(
    {
      ready: async () => true,
      choose: async () => {},
      open: (heard) => {
        hears = heard;
        return (command) => void (toEars.push(structuredClone(command)), went.push(command));
      },
    },
    {
      config: () => ({ micMode: its.micMode }) as never,
      active: () => its.active,
      speechStarted: () => void its.said.push(`over "${voice.speaker.speaking ? voice.speaker.words.trim() : ''}"`),
      nothingSaid: () => voice.speaker.release(),
      recordingEnded: (about) => {
        its.said.push('recorded');
        its.about.push(about);
      },
      asks: () => its.asks,
      speechEnded() {},
      heard: async (text) => {
        its.said.push(text);
        await its.wait;
      },
      changed: () => voice.listener.wake(),
      fail: (why) => {
        its.failed.push(why);
        stop();
      },
      problem: (why) => void its.failed.push(why),
      debug() {},
    },
  );
  const stop = (silent = true) => {
    its.active = false;
    voice.listener.tapping = false;
    voice.listener.cancel();
    if (silent) voice.speaker.cancel();
    voice.listener.wake();
  };
  const there = () => {
    for (const command of toEars.splice(0)) {
      ears ??= open();
      ears.receive(command);
      if (command.does === 'end') ears = undefined;
    }
  };
  const here = () => {
    for (const event of back.splice(0)) hears!(event);
  };
  return {
    voice,
    its,
    listener,
    speaker,
    sounds,
    playing,
    mics,
    did,
    went,
    back,
    near: () => near,
    start() {
      its.active = true;
      voice.listener.start();
    },
    stop,
    /** What goes to the user's laptop arrives there, or what comes from it. */
    there,
    here,
    async settle() {
      for (let i = 0; i < 8; i++) {
        there();
        await tick();
        here();
        await tick();
      }
    },
  };
}

test('far voice: what the user says goes over, and the microphone waits until the chat has dealt with it', async (t) => {
  const f = farApart(t);
  f.start();
  await f.settle();
  assert.deepEqual([f.did, f.mics], [['start'], ['on']]);
  f.listener.hearing = true;
  f.near().changed();
  await f.settle();
  assert.equal(f.voice.listener.hearing, true);
  f.listener.hearing = false;
  f.near().recordingEnded();
  let goes = () => {};
  f.its.wait = new Promise((r) => (goes = r));
  let listensAgain = false;
  void f
    .near()
    .heard('Run the tests')
    .then(() => (listensAgain = true));
  await f.settle();
  assert.deepEqual([f.its.said, f.voice.listener.hearing, listensAgain], [['recorded', 'Run the tests'], false, false]);
  goes();
  await f.settle();
  assert.ok(listensAgain);
  // The program of a sound can't be started, and the one of the microphone can't either.
  f.near().problem('no say');
  f.near().fail('no rec');
  await f.settle();
  assert.deepEqual([f.its.failed, f.its.active, f.mics.at(-1)], [['no say', 'no rec'], false, 'off']);
  assert.equal(f.went.at(-1)?.does, 'end');
});

test('far voice: a chat knows at once that it speaks, and for how long', async (t) => {
  const f = farApart(t);
  f.start();
  f.voice.speaker.enqueue('  ');
  assert.equal(f.voice.speaker.speaking, false);
  f.voice.speaker.enqueue('one');
  f.voice.speaker.enqueue('two');
  assert.equal(f.voice.speaker.speaking, true);
  await f.settle();
  assert.equal(f.speaker.words.trim(), 'one');
  f.playing.shift()!(true);
  await f.settle();
  assert.equal(f.voice.speaker.speaking, true, 'the second one is still to come');
  // A third is on its way when the second has ended.
  f.playing.shift()!(true);
  await tick();
  f.voice.speaker.enqueue('three');
  f.here();
  assert.equal(f.voice.speaker.speaking, true);
  f.there();
  await f.settle();
  // The user says goodbye: the microphone is off, and the last sentence is still spoken.
  f.stop(false);
  await f.settle();
  assert.deepEqual([f.mics.at(-1), f.voice.speaker.speaking, f.went.at(-1)?.does], ['off', true, 'drop']);
  f.playing.shift()!(true);
  await f.settle();
  assert.deepEqual([f.voice.speaker.speaking, f.went.at(-1)?.does, f.did.at(-1)], [false, 'end', 'dispose']);
  // Nothing is spoken without a user who wanted to talk.
  const { length } = f.went;
  f.voice.speaker.enqueue('four');
  assert.deepEqual([f.went.length, f.voice.speaker.speaking], [length, false]);
});

test('far voice: it falls silent before the chat knows that the user talks over it', async (t) => {
  const f = farApart(t);
  f.start();
  f.voice.speaker.enqueue('I changed the parser');
  await f.settle();
  f.near().speechStarted();
  assert.equal(f.sounds.at(-1), 'pause', 'nothing has gone over yet');
  await f.settle();
  assert.equal(f.its.said.at(-1), 'over "I changed the parser"');
  // It was nothing, but the user has begun to talk again before that arrives.
  f.near().nothingSaid();
  f.here();
  f.near().speechStarted();
  f.there();
  assert.equal(f.sounds.at(-1), 'pause', 'it stays silent');
  await f.settle();
  f.near().nothingSaid();
  await f.settle();
  assert.equal(f.sounds.at(-1), 'resume');
  // The chat says something else, and the user talks already again.
  f.voice.speaker.cancel();
  f.voice.speaker.enqueue('Something new');
  f.listener.hearing = true;
  f.near().speechStarted();
  f.there();
  await tick();
  assert.ok(!f.sounds.includes('Something new'));
  await f.settle();
  f.listener.hearing = false;
  f.near().nothingSaid();
  await f.settle();
  assert.equal(f.sounds.at(-1), 'Something new');
});

test('far voice: tap to talk', async (t) => {
  const f = farApart(t);
  f.its.micMode = 'tapToTalk';
  f.start();
  await f.settle();
  assert.deepEqual([f.mics, f.listener.tapping], [['ready'], false]);
  const tap = () => {
    f.voice.listener.tapping = true;
    f.voice.listener.wake();
  };
  tap();
  await f.settle();
  assert.deepEqual([f.mics, f.listener.tapping], [['ready', 'on'], true]);
  // The user has said all.
  f.voice.listener.finish();
  f.voice.listener.wake();
  await f.settle();
  assert.deepEqual([f.did.at(-1), f.listener.tapping], ['finish', false], 'what was recorded is kept');
  f.near().recordingEnded();
  await f.settle();
  // The next recording ends by itself, as it got too long. It doesn't begin again with what was still on its way.
  tap();
  await f.settle();
  f.listener.tapping = false;
  f.near().recordingEnded();
  f.its.micMode = 'tapToTalk';
  f.voice.listener.muted = false;
  f.voice.listener.wake();
  await f.settle();
  assert.deepEqual([f.voice.listener.tapping, f.listener.tapping, f.mics.at(-1)], [false, false, 'ready']);
  tap();
  await f.settle();
  assert.ok(f.listener.tapping);
});

test('far voice: the microphone hears nothing while it is muted, and when it is gone the chat says why', async (t) => {
  const f = farApart(t);
  f.start();
  await f.settle();
  f.voice.listener.muted = true;
  f.voice.listener.cancel();
  f.voice.listener.wake();
  f.there();
  assert.deepEqual([f.listener.muted, f.did.at(-1), f.mics.at(-1)], [true, 'cancel', 'muted']);
  const listens = f.went.findIndex((c) => c.does === 'listen' && c.muted);
  assert.ok(listens >= 0 && listens < f.went.findIndex((c) => c.does === 'drop'), 'it is told that before what it records is thrown away');
  f.voice.speaker.enqueue('one');
  f.back.push({ says: 'gone', why: 'The connection broke.' });
  f.here();
  assert.deepEqual([f.its.failed, f.its.active, f.voice.speaker.speaking], [['The connection broke.'], false, false]);
  // It can begin again.
  f.start();
  f.back.push({ says: 'gone', why: 'Once more.' });
  f.stop();
  f.here();
  assert.equal(f.its.failed.length, 1, 'nobody has to hear why something is gone that they have ended');
});

test('far voice: a chat hears which question the user knew when they answered', async (t) => {
  const f = farApart(t);
  f.its.asks = 7;
  f.start();
  await f.settle();
  // The next question comes up while they answer the first one, and is still on its way when they have said it.
  f.its.asks = 8;
  f.voice.listener.wake();
  f.near().recordingEnded();
  f.here();
  assert.deepEqual(f.its.about, [7]);
  await f.settle();
  f.near().recordingEnded();
  f.here();
  assert.deepEqual(f.its.about, [7, 8]);
  f.its.asks = 0;
  f.voice.listener.wake();
  await f.settle();
  f.near().recordingEnded();
  f.here();
  assert.deepEqual(f.its.about, [7, 8, 0]);
});

test('far voice: a chat knows whether anybody would hear it', async (t) => {
  const f = farApart(t);
  assert.equal(f.voice.speaker.canSpeak, false, 'the user types');
  f.start();
  assert.equal(f.voice.speaker.canSpeak, true);
  f.stop();
  assert.equal(f.voice.speaker.canSpeak, false);
});
