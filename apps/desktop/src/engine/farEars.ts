import type { UserVoice } from '@antiphon/core/voice/userVoice';
import type { EngineEvent } from '@antiphon/shared/desk/messages';
import type { EarsEvent } from '@antiphon/shared/voice/ears';
import type { Calls } from './calls';

/** The user sits at another laptop, and so their microphone is there. This is the way to it, for all conversations of an engine. */
export class FarEars implements UserVoice {
  private readonly lines = new Map<number, (event: EarsEvent) => void>();
  private last = 0;

  constructor(
    private readonly calls: Pick<Calls, 'call'>,
    private readonly send: (event: Extract<EngineEvent, { type: 'ears' }>) => void,
  ) {}

  ready = (): Promise<boolean> => this.calls.call('mayTalk');

  choose = (): Promise<void> => this.calls.call('chooseVoice');

  open: UserVoice['open'] = (heard) => {
    const line = ++this.last;
    this.lines.set(line, heard);
    return (command) => {
      if (!this.lines.has(line)) return;
      if (command.does === 'end') this.lines.delete(line);
      this.send({ type: 'ears', line, command });
    };
  };

  heard(line: number, event: EarsEvent): void {
    const heard = this.lines.get(line);
    if (event.says === 'gone') this.lines.delete(line);
    heard?.(event);
  }
}
