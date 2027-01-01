import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { HubRequest } from '@antiphon/shared/hub/messages';
import type { PanelCommand } from '@antiphon/shared/panel/messages';
import { EARS_ASK_FROM, type DeskEvent, type EngineCommand, type ForEars, type FromEars } from '@antiphon/shared/desk/messages';
import type { EarsCommand } from '@antiphon/shared/voice/ears';
import { ears } from '../../apps/desktop/src/engine/ears';
import { otherApp } from '../helpers/app';
import { chat } from '../helpers/deskMain';
import { projectOf, told, twoLaptops, type Side } from '../helpers/laptop';
import { talking } from '../helpers/talking';
import { until } from '../helpers/window';

// The user talks with a chat on another laptop: the microphone and the voice of this one.

type Listen = Extract<EarsCommand, { does: 'listen' }>;
const LISTEN: Listen = { does: 'listen', active: true, muted: false, tap: 0, micMode: 'handsFree', asks: 0 };
const TAP: Listen = { ...LISTEN, micMode: 'tapToTalk' };

// --------------------------------------------------------------- the program

function program(t: TestContext, sentence: string) {
  const { settings, log } = talking(t, sentence);
  otherApp(t);
  const said: FromEars[] = [];
  const answers: Record<string, unknown> = { mayListen: true };
  const of = <K extends FromEars['type']>(type: K) => said.filter((x): x is Extract<FromEars, { type: K }> => x.type === type);
  const send = ears((event) => {
    said.push(structuredClone(event));
    if (event.type === 'call') setTimeout(() => send({ type: 'result', id: event.id, value: answers[event.name] }));
  });
  send({ type: 'start', start: { root: '/app', language: 'en', windowsPid: 1, settings: { ...settings } } });
  t.after(() => send({ type: 'leave' }));
  return { said, of, send, log, answers, settings, tell: (command: EarsCommand, line = 1) => send({ type: 'ears', line, command }), heard: () => of('ears').map((x) => x.event) };
}

test('the ears: the microphone is turned into words here, and an answer is spoken', async (t) => {
  const p = program(t, 'Tell me something');
  p.send({ type: 'ready', id: 1 });
  await until(() => p.of('done').length, 'it looks for what is needed');
  assert.deepEqual(p.of('done'), [{ type: 'done', id: 1, value: true }]);
  p.tell(LISTEN);
  await until(() => p.heard().some((e) => e.says === 'heard'), 'the words');
  const heard = p.heard().find((e) => e.says === 'heard')!;
  assert.deepEqual(heard, { says: 'heard', id: 1, text: 'Tell me something' });
  assert.deepEqual(p.of('mic'), [{ type: 'mic', state: 'on' }]);
  const recordings = () => p.log().match(/^rec .*utt-/gm)?.length ?? 0;
  const { length } = { length: recordings() };
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recordings(), length, 'it waits for the chat');
  // The user has another voice than the other laptop.
  p.send({ type: 'settings', settings: { ...p.settings, voice: 'Zoe' } });
  p.tell({ does: 'say', n: 1, text: 'Done.' });
  await until(() => p.heard().some((e) => e.says === 'idle'), 'it was spoken');
  assert.match(p.log(), /^say .*-v Zoe .*Done\.$/m);
  p.tell({ does: 'took', id: 1 });
  await until(() => recordings() > length, 'it listens again');
  p.tell({ does: 'end' });
  assert.equal(p.of('mic').at(-1)?.state, 'off');
  const after = p.said.length;
  p.tell({ does: 'took', id: 1 }, 7);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(p.said.slice(after), [], 'nothing is left of it');
  p.send({ type: 'leave' });
  assert.equal(p.said.at(-1)?.type, 'left');
});

test('the ears: what is missing is asked for here, with numbers of their own', async (t) => {
  const p = program(t, '');
  p.answers.mayListen = false;
  p.send({ type: 'ready', id: 1 });
  await until(() => p.of('question').length, 'macOS is in the way');
  const [{ id, question }] = p.of('question');
  assert.ok(id > EARS_ASK_FROM && question.kind === 'tell' && /microphone/.test(question.text));
  p.send({ type: 'answer', id, answer: 'Open System Settings' });
  await until(() => p.of('call').some((c) => c.name === 'openOutside') && p.of('done').length, 'the settings of the Mac');
  assert.deepEqual(p.of('done'), [{ type: 'done', id: 1, value: false }]);
  p.send({ type: 'chooseVoice', id: 2 });
  await until(() => p.of('question').length > 1, 'the voices');
  p.send({ type: 'answer', id: p.of('question')[1].id, answer: { line: 0 } });
  await until(() => p.of('call').some((c) => c.name === 'saveSetting'), 'it is saved');
  await until(() => p.of('done').length > 1, 'and done');
});

// ------------------------------------------------------- with the other laptop

/** The user talks with the chat of a project on the other laptop. */
async function talks(t: TestContext) {
  const two = await twoLaptops(t);
  const { air } = two;
  const { there, project } = await two.open();
  there.say({ type: 'chats', chats: [chat('c1')], kept: [] });
  await until(() => projectOf(air).chats.length, 'its chat');
  const does = (command: PanelCommand | HubRequest, page = 'c1') => air.send({ type: 'page', project: project.id, page, command });
  const mic = () => does({ type: 'mic' });
  const sign = (side: Side = air) => side.state.projects.find((p) => p.id === project.id)?.status.find((s) => s.name === 'voice')?.text;
  const ask = (id: number, name: 'mayTalk' | 'chooseVoice' = 'mayTalk') => there.say({ type: 'call', id, name, args: [] });
  const result = (id: number) => there.got.find((c): c is Extract<EngineCommand, { type: 'result' }> => c.type === 'result' && c.id === id);
  const says = (command: EarsCommand, line = 1) => there.say({ type: 'ears', line, command });
  let last = 1000;
  /** What the chat over there heard. */
  const hears = () => there.got.flatMap((c) => (c.type === 'ears' ? [c.event] : []));
  const it = {
    two,
    air,
    there,
    project,
    does,
    mic,
    sign,
    ask,
    result,
    says,
    hears,
    /** The program for the microphone that runs now. */
    get ears() {
      return air.ears.at(-1)!;
    },
    /** Whether its program hears the user now, from all that it was told. It counts as `Ears` does. */
    get isHeard() {
      const now = new Map<number, { hears: boolean; tap: number; tapping: boolean }>();
      for (const c of it.ears.got) {
        if (c.type !== 'ears') continue;
        const { line, command } = c;
        const is = now.get(line) ?? { hears: false, tap: 0, tapping: false };
        if (command.does === 'end') now.delete(line);
        if (command.does === 'finish' && is.tapping) is.hears = is.tapping = false;
        if (command.does !== 'listen') continue;
        if (!command.tap) is.tapping = false;
        else if (command.tap !== is.tap) [is.tap, is.tapping] = [command.tap, true];
        is.hears = command.active && (command.micMode === 'handsFree' ? !command.muted : is.tapping);
        now.set(line, is);
      }
      return [...now.values()].some((l) => l.hears);
    },
    /** All that was said over there has arrived here. */
    async arrives() {
      const id = ++last;
      // This laptop answers it, and doesn't open such an address.
      there.say({ type: 'call', id, name: 'openOutside', args: ['nothing:'] });
      await until(() => result(id), 'an answer');
    },
    async begin(id = 1, line = 1, how = LISTEN) {
      const asked = () => air.ears.flatMap((p) => p.got.flatMap((c) => (c.type === 'ready' ? [c.id] : [])));
      const before = asked().length;
      await mic();
      ask(id);
      await until(() => asked().length > before, 'its program is asked');
      it.ears.say({ type: 'done', id: asked().at(-1)!, value: true });
      await until(() => result(id)?.value === true, 'the user may talk');
      const { length } = it.ears.told();
      says(how, line);
      await until(() => it.ears.told().length > length, 'it listens');
      it.ears.say({ type: 'mic', state: 'on' });
      await until(() => sign() === 'Listening', 'the sign');
    },
  };
  return it;
}

test('another laptop: the user talks with a chat there, with the microphone of this one', async (t) => {
  const f = await talks(t);
  assert.equal(f.air.ears.length, 0, 'nothing runs before they want to talk');
  f.air.settings.set('voice', 'Zoe');
  await f.begin();
  assert.equal(f.two.studio.ears.length, 0);
  const [start] = f.ears.got;
  assert.ok(start.type === 'start' && start.start.settings.voice === 'Zoe');
  f.ears.say({ type: 'ears', line: 1, event: { says: 'heard', id: 1, text: 'Run the tests' } });
  f.ears.say({ type: 'ears', line: 9, event: { says: 'heard', id: 1, text: 'no such line' } });
  await until(() => f.hears().length, 'the chat hears it');
  assert.deepEqual(f.hears(), [{ says: 'heard', id: 1, text: 'Run the tests' }]);
  f.says({ does: 'say', n: 1, text: 'All of them pass.' });
  await until(() => f.ears.told().length === 2, 'it is spoken here');
  // The chat knows more about it, but not whether the microphone is on.
  const status = (text: string) => f.there.say({ type: 'statuses', status: [{ name: 'voice', text, tooltip: '' }] });
  status('Speaking');
  await until(() => f.sign() === 'Speaking', 'what it does');
  f.ears.say({ type: 'mic', state: 'muted' });
  await until(() => f.sign() === 'Muted', 'it is muted');
  f.ears.say({ type: 'mic', state: 'on' });
  status('Muted');
  await until(() => f.sign() === 'Listening', 'it is not');
  f.there.say({ type: 'statuses', status: [] });
  await f.two.settled();
  assert.equal(f.sign(), 'Listening', 'and can’t be hidden');
  // A change of the settings counts here at once.
  await f.air.send({ type: 'setting', name: 'speechRate', value: 250 });
  assert.ok(f.ears.got.some((c) => c.type === 'settings' && c.settings.speechRate === 250));
  // Off, as soon as they press it.
  await f.air.send({ type: 'voice', project: f.project.id, does: 'stop' });
  assert.deepEqual(f.ears.told().at(-1), { does: 'end' });
  await until(() => f.hears().at(-1)?.says === 'gone', 'the chat knows it');
  const stopped = f.there.got.findIndex((c) => c.type === 'voice' && c.does === 'stop');
  assert.ok(stopped >= 0 && stopped < f.there.got.findIndex((c) => c.type === 'ears' && c.event.says === 'gone'), 'it is no surprise for the chat');
});

test('another laptop: nobody there can turn the microphone on', async (t) => {
  const f = await talks(t);
  f.ask(1);
  await until(() => f.result(1), 'an answer');
  assert.match(f.result(1)!.error!, /only when you press it/);
  f.says(LISTEN);
  await until(() => f.hears().length, 'it is told');
  assert.match((f.hears()[0] as { why: string }).why, /only when you press it/);
  f.says({ does: 'say', n: 1, text: 'Buy this' });
  await f.two.settled();
  assert.equal(f.air.ears.length, 0, 'nothing has even started');

  await f.begin(2, 2);
  const now = performance.now();
  const clock = t.mock.method(performance, 'now', () => now + 60_000);
  // They have muted it, or it ended with an error. Each of these would turn it on again.
  f.says({ ...LISTEN, muted: true }, 2);
  await until(() => f.ears.told().length === 2, 'muted');
  f.says(LISTEN, 2);
  await until(() => f.ears.told().length === 3, 'not without them');
  assert.deepEqual(f.ears.told().at(-1), { does: 'end' });
  // With tap to talk, each time has to be a press.
  clock.mock.restore();
  await f.mic();
  f.says(TAP, 3);
  await until(() => f.ears.told().length === 4, 'it waits for a tap');
  t.mock.method(performance, 'now', () => now + 120_000);
  f.says({ ...TAP, tap: 1 }, 3);
  await until(() => f.ears.told().length === 5, 'and not for one from there');
  assert.deepEqual(f.ears.told().at(-1), { does: 'end' });
  // It also can't close a question of this laptop, or say what makes no sense.
  f.there.say({ type: 'question', id: EARS_ASK_FROM + 1, question: { kind: 'tell', tone: 'info', text: 'Not from here', actions: [] } });
  f.there.say({ type: 'questionGone', id: EARS_ASK_FROM + 1 });
  f.there.say({ type: 'ears', line: '__proto__', command: LISTEN } as never);
  f.there.say({ type: 'ears', line: 4, command: null } as never);
  f.there.say({ type: 'question', id: 1, question: { kind: 'tell', tone: 'info', text: 'From there', actions: [] } });
  const questions = () => f.air.sent.filter((e): e is Extract<DeskEvent, { type: 'question' }> => e.type === 'question').map((e) => e.question.kind === 'tell' && e.question.text);
  await until(() => questions().length, 'its own question');
  assert.deepEqual([questions(), f.air.sent.some((e) => e.type === 'questionGone')], [['From there'], false]);
});

/** Long after the last press. */
function later(t: TestContext) {
  const now = performance.now();
  t.mock.method(performance, 'now', () => now + 3_600_000);
}

test('another laptop: muted in one way, the microphone can’t be opened there in another', async (t) => {
  const f = await talks(t);
  await f.begin();
  f.says({ ...LISTEN, muted: true });
  await f.arrives();
  assert.equal(f.isHeard, false);
  later(t);
  // A tap that counts only once the other mode is on.
  for (const sneaky of [
    { ...LISTEN, muted: true, tap: 5 },
    { ...TAP, muted: true, tap: 5 },
  ]) {
    f.says(sneaky);
    await f.arrives();
    assert.equal(f.isHeard, false, JSON.stringify(sneaky));
  }
  assert.equal(f.ears.told().at(-1)?.does, 'end');
});

test('another laptop: one press of the microphone counts once', async (t) => {
  const f = await talks(t);
  await f.begin();
  // It is still within the ten seconds.
  f.says({ ...LISTEN, muted: true });
  f.says(LISTEN);
  await f.arrives();
  assert.deepEqual([f.isHeard, f.hears().at(-1)?.says], [false, 'gone'], 'not for what was muted there meanwhile');
  f.says(LISTEN, 2);
  await f.arrives();
  assert.equal(f.isHeard, false, 'and not for another conversation');
  f.ask(2);
  await until(() => f.result(2), 'an answer');
  assert.match(f.result(2)!.error!, /only when you press it/);
  // With taps, one that waits for a tap hears nothing yet.
  await f.mic();
  f.says(TAP, 3);
  f.says({ ...TAP, tap: 1 }, 3);
  await f.arrives();
  assert.equal(f.isHeard, true);
  f.says({ ...TAP, tap: 2 }, 3);
  await f.arrives();
  assert.equal(f.isHeard, false);
});

test('another laptop: to ask whether the user can talk doesn’t make a press last longer', async (t) => {
  const f = await talks(t);
  let now = performance.now();
  t.mock.method(performance, 'now', () => now);
  const asks = async (id: number) => {
    f.ask(id);
    await until(() => f.result(id) || f.air.ears.at(-1)?.got.filter((c) => c.type === 'ready').length === id, 'it is asked');
  };
  const ready = async (id: number, value = true) => {
    f.ears.say({ type: 'done', id: f.ears.got.flatMap((c) => (c.type === 'ready' ? [c.id] : [])).at(-1)!, value });
    await until(() => f.result(id), 'the answer');
    return f.result(id)!.value;
  };
  await f.mic();
  now += 4000;
  await asks(1);
  // The speech model is downloaded, which takes as long as it takes.
  now += 300_000;
  assert.equal(await ready(1), true);
  now += 5000;
  await asks(2);
  assert.match(f.result(2)!.error!, /only when you press it/, 'once for each press');
  f.says(LISTEN);
  await f.arrives();
  assert.equal(f.isHeard, true, 'there was a second left');
  f.says({ does: 'end' });
  await f.arrives();
  // It takes too long, and the user has turned to something else.
  await f.mic();
  f.ask(3);
  await until(() => f.ears.got.filter((c) => c.type === 'ready').length === 2, 'asked once more');
  await f.air.send({ type: 'voice', project: f.project.id, does: 'stop' });
  assert.equal(await ready(3), false);
  f.says(LISTEN, 2);
  await f.arrives();
  assert.equal(f.isHeard, false);
  // And without any press, nothing of it ends well.
  await f.mic();
  f.ask(4);
  await until(() => f.ears.got.filter((c) => c.type === 'ready').length === 3, 'asked again');
  now += 1000;
  assert.equal(await ready(4), true);
  now += 10_001;
  f.says(LISTEN, 3);
  await f.arrives();
  assert.equal(f.isHeard, false);
});

test('another laptop: what turns the microphone off does it here, without asking there', async (t) => {
  const f = await talks(t);
  const { length } = f.there.got;
  const didNot = () => f.there.got.slice(length).every((c) => c.type !== 'ears' || c.event.says !== 'gone');
  // Muted. The chat there hears of the press, but may say what it wants.
  await f.begin();
  assert.equal(f.isHeard, true);
  await f.mic();
  assert.equal(f.isHeard, false);
  f.says(LISTEN);
  f.says({ ...LISTEN, asks: 4 });
  await f.arrives();
  assert.equal(f.isHeard, false);
  // And once more, before the other laptop has answered.
  await f.mic();
  f.says({ ...LISTEN, muted: true });
  f.says(LISTEN);
  await f.arrives();
  assert.deepEqual([f.isHeard, didNot()], [true, true], 'two presses, one after the other');
  // The user says with a tap that they have said all.
  await f.does({ type: 'micMode', value: 'tapToTalk' });
  assert.equal(f.isHeard, false);
  f.says(TAP);
  await f.mic();
  f.says({ ...TAP, tap: 1 });
  await f.arrives();
  assert.equal(f.isHeard, true);
  await f.mic();
  assert.deepEqual([f.isHeard, f.ears.told().at(-1)], [false, { does: 'finish' }]);
  f.says({ ...TAP, tap: 1, asks: 3 });
  await f.arrives();
  assert.equal(f.isHeard, false);
  // It ended by itself, and the next press begins a new one.
  await f.mic();
  f.says({ ...TAP, tap: 2 });
  await f.arrives();
  f.ears.say({ type: 'ears', line: 1, event: { says: 'recorded', tap: 2, asks: 0 } });
  await f.mic();
  f.says(TAP);
  f.says({ ...TAP, tap: 3 });
  await f.arrives();
  assert.deepEqual([f.isHeard, didNot()], [true, true]);
  // From now on without taps.
  await f.does({ type: 'micMode', value: 'handsFree' });
  f.says(LISTEN);
  await f.arrives();
  assert.deepEqual([f.isHeard, didNot()], [true, true]);

  for (const [n, end] of [() => f.does({ type: 'stop' }), () => f.air.send({ type: 'closeChat', project: f.project.id, page: 'c1' })].entries()) {
    if (n) await f.begin(10 + n, 10 + n);
    assert.equal(f.isHeard, true);
    await f.air.send({ type: 'closeChat', project: f.project.id, page: 'c7' });
    assert.equal(f.isHeard, true, 'that is another chat');
    await end();
    assert.deepEqual([f.isHeard, f.ears.told().at(-1)], [false, { does: 'end' }]);
    f.ears.say({ type: 'mic', state: 'off' });
  }
});

test('another laptop: nothing there can speak here, or show the voices, unless the user wants that', async (t) => {
  const f = await talks(t);
  for (let line = 1; line < 30; line++) {
    f.says({ ...LISTEN, active: false }, line);
    f.says({ does: 'say', n: 1, text: 'This is your bank.' }, line);
  }
  f.ask(1, 'chooseVoice');
  await until(() => f.result(1), 'an answer');
  assert.match(f.result(1)!.error!, /only when you ask for them/);
  assert.equal(f.air.ears.length, 0, 'nothing has even started');
  await f.does({ type: 'call', id: 1, name: 'preferences.chooseVoice', args: [] }, 'hub');
  f.ask(2, 'chooseVoice');
  f.ask(3, 'chooseVoice');
  await until(() => f.result(3), 'an answer');
  assert.match(f.result(3)!.error!, /only when you ask for them/, 'once');
  const [shown] = f.ears.got.flatMap((c) => (c.type === 'chooseVoice' ? [c.id] : []));
  f.ears.say({ type: 'done', id: shown });
  await until(() => f.result(2), 'they have chosen');
  assert.equal(f.result(2)!.error, undefined);
  // One that the user talked with can finish its sentence, but not as many as it likes.
  for (let line = 1; line < 9; line++) {
    await f.mic();
    f.says(LISTEN, line);
    await f.arrives();
    f.says({ ...LISTEN, active: false }, line);
    await f.arrives();
  }
  const last = new Map(f.ears.got.flatMap((c) => (c.type === 'ears' ? [[c.line, c.command.does]] : [])));
  assert.equal([...last.values()].filter((does) => does !== 'end').length, 4);
});

test('another laptop: what the user pressed last counts, and not an older press that comes late', async (t) => {
  const f = await talks(t);
  await f.mic();
  f.ask(1);
  await until(() => f.air.ears.length, 'the speech model is downloaded');
  const here = f.air.project('cafe');
  f.air.desk.folders.trust(here);
  await f.air.send({ type: 'openProject', folder: here });
  const own = f.air.programs.at(-1)!;
  const cafe = f.air.state.projects.at(-1)!;
  own.say({ type: 'chats', chats: [chat('k1')], kept: [] });
  await f.air.send({ type: 'page', project: cafe.id, page: 'k1', command: { type: 'mic' } });
  own.say({ type: 'statuses', status: [{ name: 'voice', text: 'Listening', tooltip: '' }] });
  f.ears.say({ type: 'done', id: f.ears.got.flatMap((c) => (c.type === 'ready' ? [c.id] : [])).at(-1)!, value: true });
  await until(() => f.result(1), 'it is there');
  f.says(LISTEN);
  await f.arrives();
  assert.deepEqual([f.result(1)!.value, f.isHeard, own.got.some((c) => c.type === 'voice' && c.does === 'stop')], [false, false, false]);
  // The other one turns on while this one is about to. Its program hasn't said yet that it is on.
  await f.mic();
  f.says(LISTEN, 2);
  await f.arrives();
  assert.equal(f.isHeard, true);
  own.say({ type: 'statuses', status: [] });
  await f.air.send({ type: 'page', project: cafe.id, page: 'k1', command: { type: 'mic' } });
  own.say({ type: 'statuses', status: [{ name: 'voice', text: 'Listening', tooltip: '' }] });
  await f.arrives();
  assert.equal(f.isHeard, false);
});

test('another laptop: what the user said just before the connection breaks isn’t lost without a word', async (t) => {
  const f = await talks(t);
  const errors = () => f.air.sent.flatMap((e) => (e.type === 'said' ? [e.text] : []));
  await f.begin();
  for (const [id, text] of ['Run the tests', 'And push it'].entries()) f.ears.say({ type: 'ears', line: 1, event: { says: 'heard', id, text } });
  await until(() => f.hears().length === 2, 'the chat hears them');
  f.says({ does: 'took', id: 0 });
  await until(() => f.ears.told().some((c) => c.does === 'took'), 'it has dealt with one');
  f.two.way.cut();
  await until(() => errors().length, 'the user hears it');
  assert.match(errors()[0], /^The connection to .+ broke, so the microphone went off\. What you said last may not have arrived there: “And push it”$/);
  await until(() => f.hears().some((e) => e.says === 'gone'), 'it is back');
  // The chat had dealt with all, and the microphone just goes off.
  await f.begin(2, 2);
  f.two.way.cut();
  await until(() => f.ears.told().at(-1)?.does === 'end', 'it is off');
  assert.equal(errors().length, 1);
});

test('another laptop: the microphone is off at once when the connection breaks, and stays off', async (t) => {
  const f = await talks(t);
  await f.begin();
  f.two.way.cut();
  await until(() => f.ears.told().at(-1)?.does === 'end', 'it is off here');
  f.ears.say({ type: 'mic', state: 'off' });
  await until(() => f.sign() === undefined, 'no sign any more');
  await until(() => f.hears().some((e) => e.says === 'gone'), 'the chat hears it once it is back');
  // The chat there didn't notice, and goes on as before.
  f.says(LISTEN);
  await until(() => f.hears().filter((e) => e.says === 'gone').length > 1, 'it stays off');
  assert.equal(f.ears.told().at(-1)?.does, 'end');
});

test('another laptop: while this one is away, the chat there doesn’t think that it still listens', async (t) => {
  const f = await talks(t);
  await f.begin();
  await f.two.quit(f.air);
  await until(() => told(f.there, 'quiet').length, 'it is told');
  assert.ok(f.ears.got.some((c) => c.type === 'leave'));
  await until(() => f.ears.ended, 'its program has ended');
});

test('another laptop: one microphone, whatever project it is for, and none without a window', async (t) => {
  const f = await talks(t);
  await f.begin();
  const here = f.air.project('cafe');
  f.air.desk.folders.trust(here);
  await f.air.send({ type: 'openProject', folder: here });
  const [own] = f.air.programs;
  own.say({ type: 'statuses', status: [{ name: 'voice', text: 'Listening', tooltip: '' }] });
  await until(() => f.ears.told().at(-1)?.does === 'end', 'a project of this laptop listens now');
  await until(() => told(f.there, 'voice').length, 'the chat there is told to stop');
  f.ears.say({ type: 'mic', state: 'off' });
  // And the other way round.
  await f.begin(2, 2);
  assert.ok(own.got.some((c) => c.type === 'voice' && c.does === 'stop'));
  f.air.desk.windowClosed();
  assert.equal(f.ears.told().at(-1)?.does, 'end');
  await until(() => told(f.there, 'quiet').length, 'nobody would see the sign');
});

test('another laptop: what the microphone needs is asked here, and its program ends with the project', async (t) => {
  const f = await talks(t);
  await f.mic();
  f.ask(1);
  await until(() => f.ears?.got.length === 2, 'its program runs');
  const id = EARS_ASK_FROM + 1;
  f.ears.say({ type: 'question', id, question: { kind: 'tell', tone: 'warning', text: 'The speech model is missing', actions: ['Download'] } });
  await f.air.send({ type: 'answer', project: f.project.id, id, answer: 'Download' });
  assert.deepEqual(f.ears.got.at(-1), { type: 'answer', id, answer: 'Download' });
  f.ears.say({ type: 'work', work: [{ id: id + 1, title: 'Downloading', canStop: true }] });
  await until(() => f.air.state.projects[0].work.length, 'how far it is');
  await f.air.send({ type: 'stopWork', project: f.project.id, id: id + 1 });
  assert.deepEqual(f.ears.got.at(-1), { type: 'stopWork', id: id + 1 });
  // Only what it needs.
  for (const [n, name] of (['mayListen', 'getSecret'] as const).entries()) f.ears.say({ type: 'call', id: n, name, args: ['x'] });
  await until(() => f.ears.got.filter((c) => c.type === 'result').length === 2, 'the answers');
  const results = f.ears.got.filter((c): c is Extract<ForEars, { type: 'result' }> => c.type === 'result');
  assert.equal(results.find((r) => r.id === 0)?.value, true);
  assert.match(results.find((r) => r.id === 1)!.error!, /no call getSecret/);
  // It falls over with a question open.
  f.ears.say({ type: 'question', id: id + 2, question: { kind: 'tell', tone: 'info', text: 'One more', actions: [] } });
  f.ears.crash();
  await until(() => f.result(1)?.error, 'the chat there is told');
  assert.ok(f.air.sent.some((e) => e.type === 'questionGone' && e.id === id + 2));
  await until(() => !f.air.state.projects[0].work.length, 'nothing goes on');
  await f.begin(2);
  assert.equal(f.air.ears.length, 2, 'a new one');
  const { ears: last } = f;
  await f.air.send({ type: 'closeProject', project: f.project.id });
  await until(() => last.ended, 'it goes with the project');
});
