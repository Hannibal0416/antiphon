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
/** Muting and taps count only in their own mode, or what is said in one could open the microphone in the other. */
function listens({ active, muted, tap, micMode }: Listens): Listens {
  const isTap = micMode === 'tapToTalk';
  return { active: active === true, muted: !isTap && muted === true, tap: isTap && Number.isSafeInteger(tap) ? tap : 0, micMode: isTap ? 'tapToTalk' : 'handsFree' };
}
const hears = ({ active, muted, tap, micMode }: Listens): boolean => active && (micMode === 'tapToTalk' ? tap !== 0 : !muted);
/** Whether the microphone hears something then that it didn't hear before. */
const opens = (now: Listens, before: Listens): boolean => hears(now) && !(hears(before) && now.micMode === before.micMode && now.tap === before.tap);

/** One conversation that listens or still speaks. */
interface Line {
  /** What the other laptop said last. */
  told: Listens;
  /** It hears nothing any more, though the other laptop may not know it yet: the user muted it here, or this tap is over. */
  rests: boolean;
  /** What the user said, until the chat has dealt with it. */
  words: Map<number, string>;
}
/** One chat listens at a time, and one from before can still finish its sentence. */
const MOST_LINES = 4;
const PRESS_IT = 'the microphone goes on only when you press it. Press it once more';

/**
 * The microphone and the voice of this laptop, for the chats of one project on another one. That one may be taken over one
 * day, and must not listen to the user then. So the microphone goes on only after they pressed it here, and once for each
 * press. The sign for it is drawn from what its program says, and whatever turns it off does that here, without asking over there.
 */
export class UserEars {
  mic: MicState = 'off';
  work: DeskWork[] = [];
  private program: EarsProgram | undefined;
  private readonly lines = new Map<number, Line>();
  private readonly waiting = new Map<number, { resolve(value: boolean | undefined): void; reject(err: Error): void }>();
  private readonly asked = new Set<number>();
  private lastId = 0;
  /** Until then the microphone may go on once. */
  private until = -Infinity;
  /** And until then the other laptop may ask once whether the user can talk. */
  private mayAsk = false;
  /** Counts how often that came to an end, because it was used or the user wants something else. */
  private round = 0;
  private choosesUntil = -Infinity;
  /** In which chat the user pressed it. */
  private page: string | undefined;

  constructor(private readonly o: UserEarsHost) {}

  /** The user pressed the microphone of this chat, or of the one they talk in. If it hears them, they want it to stop. */
  pressed(page = this.page): void {
    if (this.isIn(page) && this.isHeard) this.rest();
    else this.starts(page);
  }

  /** They want to talk in this chat. */
  starts(page: string | undefined): void {
    if (this.isIn(page) && this.isHeard) return;
    this.page = page;
    this.allow();
  }

  /** They chose in this chat how the microphone works. Without taps, it hears them from then on. */
  modeIs(mode: string, page: string): void {
    const others = [...this.lines.values()].filter((l) => l.told.active && l.told.micMode !== mode);
    if (!others.length || !this.isIn(page)) return;
    if (mode === 'handsFree') this.allow();
    else this.rest();
  }

  /** This chat is gone. */
  closed(page: string): void {
    if (this.isIn(page)) this.stop('The chat was closed.');
  }

  /** They want to see the voices. */
  chooses(): void {
    this.choosesUntil = performance.now() + PRESS_MS;
  }

  private isIn(page: string | undefined): boolean {
    return this.page === undefined || page === this.page;
  }

  private isHearing({ told, rests }: Line): boolean {
    return hears(told) && !rests;
  }

  /** Somebody talks with this project, or is about to: its program says a moment later that the microphone is on. */
  get isOn(): boolean {
    return this.mic !== 'off' || [...this.lines.values()].some((l) => l.told.active);
  }

  private get isHeard(): boolean {
    return [...this.lines.values()].some((l) => this.isHearing(l));
  }

  private allow(): void {
    this.until = performance.now() + PRESS_MS;
    this.mayAsk = true;
  }

  /** What the user allowed is used, or doesn't count any more, as when they want to talk in another project. */
  forget(): void {
    this.until = -Infinity;
    this.mayAsk = false;
    this.round++;
  }

  /** The user is not heard from here on, and the conversation goes on. */
  private rest(): void {
    this.forget();
    for (const [line, it] of this.lines) {
      if (!this.isHearing(it)) continue;
      it.rests = true;
      // With taps, this one says that they have said all.
      const command: EarsCommand = it.told.micMode === 'tapToTalk' ? { does: 'finish' } : { does: 'listen', ...it.told, muted: true, asks: 0 };
      this.program?.send({ type: 'ears', line, command });
    }
  }

  async mayTalk(): Promise<boolean> {
    const left = this.until - performance.now();
    if (left <= 0 || !this.mayAsk) throw new Error(PRESS_IT);
    this.mayAsk = false;
    const { round } = this;
    const is = await this.ask('ready');
    // The window was closed meanwhile, or the user talks somewhere else.
    if (!is || round !== this.round) return false;
    // It can take long, such as when the speech model has to be downloaded first. That doesn't count, but the rest does.
    this.until = Math.max(this.until, performance.now() + left);
    return true;
  }

  async chooseVoice(): Promise<void> {
    if (performance.now() >= this.choosesUntil) throw new Error('the voices are shown only when you ask for them');
    this.choosesUntil = -Infinity;
    await this.ask('chooseVoice');
  }

  /** From the chat on the other laptop. */
  heard(line: number, said: EarsCommand): void {
    const before = this.lines.get(line);
    let command = said;
    if (said.does === 'listen') {
      const now = listens(said);
      // It speaks only in a conversation that the user began by talking.
      if (!before && !now.active) return;
      const isOpening = opens(now, before?.told ?? NOT);
      if ((isOpening || !before) && performance.now() >= this.until) return this.end([line], `${PRESS_IT[0].toUpperCase()}${PRESS_IT.slice(1)}.`);
      if (!before && this.lines.size >= MOST_LINES) return this.end([line], 'Too many chats want the microphone.');
      if (isOpening) this.forget();
      const rests = !isOpening && hears(now) && !!before?.rests;
      this.lines.set(line, { told: now, rests, words: before?.words ?? new Map() });
      command = { does: 'listen', ...now, muted: now.muted || (rests && now.micMode === 'handsFree'), asks: Number.isSafeInteger(said.asks) ? said.asks : 0 };
    } else if (!before) return;
    if (said.does === 'took') before!.words.delete(said.id);
    if (said.does === 'end') this.lines.delete(line);
    this.running().send({ type: 'ears', line, command });
  }

  /**
   * The microphone is off from here on, and nothing is spoken, until the user presses it again. Says what they said before, if
   * the chat hasn't dealt with it.
   */
  stop(why: string): string[] {
    this.forget();
    const words = [...this.lines.values()].flatMap((l) => [...l.words.values()]);
    this.end([...this.lines.keys()], why);
    return words;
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
        return this.saidBy(event.line, event.event);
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

  private saidBy(line: number, event: EarsEvent): void {
    const it = this.lines.get(line);
    if (!it) return;
    if (event.says === 'fail') {
      // It has stopped by itself, and only a new press begins again.
      it.told = NOT;
    } else if (event.says === 'recorded') {
      if (event.tap && event.tap === it.told.tap) it.rests = true;
    } else if (event.says === 'heard') it.words.set(event.id, event.text);
    this.o.tell(line, event);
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
