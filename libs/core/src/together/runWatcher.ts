import { ASKS_FIRST, type PhoneRunView } from '@antiphon/shared/phone/messages';
import { mayAnswer, phoneRunCommand } from '../phone/may';
import { errMessage } from '../util';
import type { Line } from './line';
import type { AskedEdit, FromRunner, FromWatcher, Refusal } from './messages';

/** A run that is elsewhere, or that changes only there, is looked at this often. */
const LOOKS_MS = 5000;
/** So many commands are remembered, for a phone that sends one again. */
const KEYS = 500;
const ONLY_MAC = 'That can only be done on your Mac.';
const STOPPED = 'It has stopped already.';

type Do = Extract<FromWatcher, { type: 'do' }>;

/** What a phone is shown of a run now. */
export interface RunNow {
  view: PhoneRunView;
  /** The edit that its question is about. */
  edit?: AskedEdit;
}

/** The side of a window's runs that a phone needs. */
export interface RunDesk {
  /** Or why it isn't shown. */
  look(run: string): RunNow | Refusal;
  /** Suspends it. */
  stop(run: string): void;
  /** Words for its lead. */
  say(run: string, text: string): void;
  /** To the question or request with this number. No answer skips a question. */
  answer(run: string, ask: number, answer: string | undefined): void;
}

/** The pages of runs that phones have open here. */
export class RunWatchers {
  private readonly all = new Set<{ look(): void }>();
  private timer: NodeJS.Timeout | undefined;
  /** What was said to the commands that came: why it wasn't done, or nothing. */
  private readonly took = new Map<string, string | undefined>();

  constructor(private readonly desk: RunDesk) {}

  /** Shows a run from here on, or says why not. */
  show(line: Line<FromRunner, FromWatcher>, run: string): Refusal | undefined {
    const now = this.desk.look(run);
    if ('why' in now) return now;
    let told = '';
    const tell = (it: RunNow | Refusal) => {
      if ('why' in it) {
        line.send({ type: 'no', ...it });
        return line.end();
      }
      const text = JSON.stringify(it);
      if (text === told) return;
      told = text;
      line.send({ type: 'run', ...it });
    };
    const watcher = { look: () => tell(this.desk.look(run)) };
    this.all.add(watcher);
    this.timer ??= setInterval(() => this.look(), LOOKS_MS).unref();
    line.onMessage((message) => {
      if (message.type === 'do') line.send({ type: 'took', n: message.n, error: this.take(run, message) });
    });
    line.onEnd(() => {
      this.all.delete(watcher);
      if (this.all.size) return;
      clearInterval(this.timer);
      this.timer = undefined;
    });
    tell(now);
    return undefined;
  }

  private take(run: string, message: Do): string | undefined {
    const { key } = message;
    if (key === undefined) return ONLY_MAC;
    if (this.took.has(key)) return this.took.get(key);
    let error: string | undefined;
    try {
      error = this.act(run, message);
    } catch (err) {
      error = errMessage(err);
    }
    this.took.set(key, error);
    if (this.took.size > KEYS) this.took.delete(this.took.keys().next().value!);
    return error;
  }

  /** Does it, or says why not. It looks at the run now, not at what the phone was last shown. */
  private act(run: string, { command: asked, mayAllow }: Do): string | undefined {
    const command = phoneRunCommand(asked);
    if (!command) return ONLY_MAC;
    const now = this.desk.look(run);
    if ('why' in now) return now.why;
    if (command.type === 'interrupt') return this.stop(run, now.view);
    if (command.type === 'send') return this.say(run, now.view, command.text);
    if (command.type !== 'answerPermission' && command.type !== 'answerQuestion') return ONLY_MAC;
    const { ask } = now.view;
    // By its kind too: a "yes" to a question would also allow a request.
    if (ask?.id !== command.id || ask.kind !== (command.type === 'answerPermission' ? 'permission' : 'question')) return 'That was answered already.';
    if (command.type === 'answerPermission' && !mayAnswer(command, ask, mayAllow === true)) return 'This phone may not allow that. Do it on your Mac.';
    this.desk.answer(run, command.id, command.answer);
    return undefined;
  }

  /** Only one that hasn't stopped: ending a finished run would make it a suspended one. */
  private stop(run: string, { state }: PhoneRunView): string | undefined {
    if (state !== 'queued' && state !== 'working' && state !== 'waiting') return STOPPED;
    this.desk.stop(run);
    return undefined;
  }

  private say(run: string, { state, chat, ask }: PhoneRunView, text: string): string | undefined {
    // One in a chat is written to there.
    if (chat) return ONLY_MAC;
    if (state === 'queued') return 'It is still in line.';
    if (state !== 'working' && state !== 'waiting') return STOPPED;
    // Not as its answer: the user didn't see the question when they wrote.
    if (ask) return ASKS_FIRST;
    const words = text.trim();
    // A lead has no commands of the chat, and one of them must not do something there.
    this.desk.say(run, words.startsWith('/') ? `From my phone: ${words}` : words);
    return undefined;
  }

  /** Something about a run changed. */
  look(): void {
    for (const watcher of this.all) watcher.look();
  }
}
