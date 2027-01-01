import * as os from 'node:os';
import { canTalk } from '@antiphon/core/commands/setup';
import { chooseVoice } from '@antiphon/core/commands/voicePicker';
import { setHost } from '@antiphon/core/host';
import { errMessage } from '@antiphon/core/util';
import { Ears } from '@antiphon/core/voice/far/ears';
import { EARS_ASK_FROM, type ForEars, type FromEars } from '@antiphon/shared/desk/messages';
import type { MicState } from '@antiphon/shared/voice/ears';
import { Calls } from './calls';
import { desktopHost } from './host';
import { Questions } from './questions';

/** What counts if several say something else. */
const MIC: MicState[] = ['on', 'muted', 'ready', 'off'];
const notHere = () => Promise.reject(new Error('this has nothing to do with the microphone'));

/** The microphone and the voice of this laptop, for the chats of a project on another one. */
export function ears(send: (event: FromEars) => void): (command: ForEars) => void {
  const calls = new Calls(send);
  const questions = new Questions(send, EARS_ASK_FROM);
  let settings: Record<string, unknown> = {};
  const lines = new Map<number, { ears: Ears; mic: MicState }>();
  let shown: MicState = 'off';

  function show(): void {
    const all = [...lines.values()].map((l) => l.mic);
    const now = MIC.find((state) => all.includes(state)) ?? 'off';
    if (now !== shown) send({ type: 'mic', state: (shown = now) });
  }

  function end(line: number): void {
    const { ears: it } = lines.get(line) ?? {};
    lines.delete(line);
    it?.end();
    show();
  }

  function open(line: number): Ears {
    const it: { ears: Ears; mic: MicState } = {
      mic: 'off',
      ears: new Ears(
        // What it says while it ends is for nobody.
        (event) => lines.get(line) === it && send({ type: 'ears', line, event }),
        (mic) => {
          it.mic = mic;
          show();
        },
      ),
    };
    lines.set(line, it);
    return it.ears;
  }

  const done = (id: number, work: Promise<boolean | void>) =>
    void work.then(
      (value) => send({ type: 'done', id, ...(typeof value === 'boolean' && { value }) }),
      (err: unknown) => send({ type: 'done', id, error: errMessage(err) }),
    );

  return (command) => {
    switch (command.type) {
      case 'start': {
        settings = command.start.settings;
        return setHost(
          desktopHost({
            start: { ...command.start, folder: os.homedir() },
            settings: () => settings,
            calls,
            questions,
            review: { showChanges: notHere },
            reading: { show: () => false },
            shells: { run: notHere, type: () => {} },
            run: () => {},
          }),
        );
      }
      case 'settings':
        settings = command.settings;
        return;
      case 'ready':
        return done(command.id, canTalk());
      case 'chooseVoice':
        return done(
          command.id,
          chooseVoice(() => {}),
        );
      case 'ears':
        if (command.command.does === 'end') return end(command.line);
        return (lines.get(command.line)?.ears ?? open(command.line)).receive(command.command);
      case 'answer':
        return questions.answer(command.id, command.answer);
      case 'at':
        return questions.at(command.id, command);
      case 'stopWork':
        return questions.stopWork(command.id);
      case 'result':
        return calls.result(command);
      case 'leave':
        for (const line of [...lines.keys()]) end(line);
        return send({ type: 'left' });
    }
  };
}
