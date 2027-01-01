import { errMessage } from '@antiphon/core/util';
import type { DeskWork, EngineCalls, EngineEvent, EngineStart, ForEars, FromEars } from '@antiphon/shared/desk/messages';
import type { EarsCommand, EarsEvent, MicState } from '@antiphon/shared/voice/ears';

/** So long after the user pressed the microphone it may go on. It takes the way to the other laptop and back. */
const PRESS_MS = 10_000;
const LEAVE_MS = 2000;
/** What its program may ask of the app. */
const MAY = new Set<string>(['mayListen', 'openOutside', 'openPath', 'saveSetting'] satisfies (keyof EngineCalls)[]);

/** The program in which the microphone is. */
export interface EarsProgram {
  send(command: ForEars): void;
  end(): void;
}

export interface UserEarsHost {
  start(heard: (event: FromEars) => void, ended: () => void): EarsProgram;
  common: Pick<EngineStart, 'root' | 'language' | 'windowsPid'>;
  settings(): Record<string, unknown>;
  /** To the chat on the other laptop. */
  tell(line: number, event: EarsEvent): void;
  /** For the window of this laptop. */
  asks(event: Extract<EngineEvent, { type: 'question' | 'wrong' }> | { type: 'questionGone'; id: number }): void;
  call(name: string, args: unknown[]): unknown;
  /** The microphone went on or off, or something begins or ends that takes a while. */
  changed(micWas: MicState): void;
  log(text: string): void;
}

type Listens = Pick<Extract<EarsCommand, { does: 'listen' }>, 'active' | 'muted' | 'tap' | 'micMode'>;
const NOT: Listens = { active: false, muted: false, tap: 0, micMode: 'handsFree' };
const listens = ({ active, muted, tap, micMode }: Listens): Listens => ({
  active: active === true,
  muted: muted === true,
  tap: Number.isSafeInteger(tap) ? tap : 0,
  micMode: micMode === 'tapToTalk' ? micMode : 'handsFree',
});
/** Whether the microphone hears something then that it didn't hear before. */
const opens = (now: Listens, before: Listens): boolean =>
  now.active && (!before.active || (now.micMode === 'tapToTalk' ? now.tap !== 0 && now.tap !== before.tap : !now.muted && (before.muted || before.micMode === 'tapToTalk')));

/**
 * The microphone and the voice of this laptop, for the chats of one project on another one. That one may be taken over one
 * day, and must not listen to the user then. So the microphone goes on only after they pressed it here, the sign for it is
 * drawn from what its program says, and whatever turns it off does that here, without asking over there.
 */
export class UserEars {
  mic: MicState = 'off';
  work: DeskWork[] = [];
  private program: EarsProgram | undefined;
  /** One for each conversation that listens or still speaks. */
  private readonly lines = new Map<number, Listens>();
  private readonly waiting = new Map<number, { resolve(value: boolean | undefined): void; reject(err: Error): void }>();
  private readonly asked = new Set<number>();
  private lastId = 0;
  private pressedAt = -Infinity;
  private stops = 0;

  constructor(private readonly o: UserEarsHost) {}

  /** The user wants to talk, or to go on talking. */
  pressed(): void {
    this.pressedAt = Date.now();
  }

  private get isWanted(): boolean {
    return Date.now() - this.pressedAt < PRESS_MS;
  }

  async mayTalk(): Promise<boolean> {
    if (!this.isWanted) throw new Error('the microphone goes on only when you press it. Press it once more');
    const { stops } = this;
    const is = await this.ask('ready');
    // The window was closed meanwhile, or the user talks somewhere else.
    if (!is || stops !== this.stops) return false;
    // It can take long, such as when the speech model has to be downloaded first.
    this.pressed();
    return true;
  }

  async chooseVoice(): Promise<void> {
    await this.ask('chooseVoice');
  }

  /** From the chat on the other laptop. */
  heard(line: number, said: EarsCommand): void {
    const before = this.lines.get(line);
    let command = said;
    if (said.does === 'listen') {
      const now = listens(said);
      if (opens(now, before ?? NOT) && !this.isWanted) return this.end([line], 'The microphone goes on only when you press it. Press it once more.');
      this.lines.set(line, now);
      command = { does: 'listen', ...now };
    } else if (!before) return;
    if (said.does === 'end') this.lines.delete(line);
    this.running().send({ type: 'ears', line, command });
  }

  /** The microphone is off from here on, and nothing is spoken, until the user presses it again. */
  stop(why: string): void {
    this.stops++;
    this.pressedAt = -Infinity;
    this.end([...this.lines.keys()], why);
  }

  private end(lines: number[], why: string): void {
    for (const line of lines) {
      if (this.lines.delete(line)) this.program?.send({ type: 'ears', line, command: { does: 'end' } });
      this.o.tell(line, { says: 'gone', why });
    }
  }

  /** It starts again with the next press. */
  leave(why: string): void {
    this.stop(why);
    const { program } = this;
    if (!program) return;
    this.ended(program, why);
    program.send({ type: 'leave' });
    // It stops what records, and then says that it has left.
    setTimeout(() => program.end(), LEAVE_MS).unref?.();
  }

  settingsChanged(): void {
    this.program?.send({ type: 'settings', settings: this.o.settings() });
  }

  /** What the user says to its questions. */
  answer(command: Extract<ForEars, { type: 'answer' | 'at' | 'stopWork' }>): void {
    if (command.type === 'answer') this.asked.delete(command.id);
    this.program?.send(command);
  }

  private ask(type: 'ready' | 'chooseVoice'): Promise<boolean | undefined> {
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.running().send({ type, id });
    });
  }

  private running(): EarsProgram {
    if (this.program) return this.program;
    const program: EarsProgram = this.o.start(
      (event) => (event.type === 'left' ? program.end() : this.program === program && this.said(program, event)),
      () => this.ended(program, 'The program for the microphone ended. Press the microphone once more.'),
    );
    this.program = program;
    program.send({ type: 'start', start: { ...this.o.common, settings: this.o.settings() } });
    return program;
  }

  private ended(program: EarsProgram, why: string): void {
    if (this.program !== program) return;
    this.program = undefined;
    this.end([...this.lines.keys()], why);
    for (const { reject } of this.waiting.values()) reject(new Error(why.replace(/\.$/, '')));
    this.waiting.clear();
    for (const id of this.asked) this.o.asks({ type: 'questionGone', id });
    this.asked.clear();
    this.work = [];
    this.now('off');
  }

  private now(mic: MicState): void {
    const before = this.mic;
    this.mic = mic;
    this.o.changed(before);
  }

  private said(program: EarsProgram, event: Exclude<FromEars, { type: 'left' }>): void {
    switch (event.type) {
      case 'ears':
        if (!this.lines.has(event.line)) return;
        // It has stopped by itself, and only a new press begins again.
        if (event.event.says === 'fail') this.lines.set(event.line, NOT);
        return this.o.tell(event.line, event.event);
      case 'mic':
        return this.now(event.state);
      case 'work':
        this.work = event.work;
        return this.o.changed(this.mic);
      case 'question':
        this.asked.add(event.id);
        return this.o.asks(event);
      case 'wrong':
        return this.o.asks(event);
      case 'done': {
        const w = this.waiting.get(event.id);
        this.waiting.delete(event.id);
        return event.error === undefined ? w?.resolve(event.value) : w?.reject(new Error(event.error));
      }
      case 'call':
        return void this.call(program, event);
      case 'log':
        return this.o.log(event.text);
    }
  }

  private async call(program: EarsProgram, { id, name, args }: Extract<FromEars, { type: 'call' }>): Promise<void> {
    let result: { value?: unknown; error?: string };
    try {
      if (!MAY.has(name)) throw new Error(`there is no call ${name}`);
      result = { value: await this.o.call(name, args) };
    } catch (err) {
      result = { error: errMessage(err) };
    }
    program.send({ type: 'result', id, ...result });
  }
}
