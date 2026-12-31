import type { Choice, ChangedFile, FilesQuestion, Host, ListButton, ListOptions, Message, Progress, Tone } from '../host';
import type { FromRunner, FromWatcher } from './messages';

const button = ({ id, icon, tooltip }: ListButton): ListButton => ({ id, icon, tooltip });
const line = ({ label, icon, description, detail, heading, buttons }: Choice): Choice => ({ label, icon, description, detail, heading, buttons: buttons?.map(button) });
const list = ({ title, placeHolder, matchOnDescription, matchOnDetail, buttons }: ListOptions<never>) => ({ title, placeHolder, matchOnDescription, matchOnDetail, buttons: buttons?.map(button) });

/** What goes to the other window, by the name of what its host does. All of it is plain data. */
interface Calls {
  tell(tone: Tone, what: string | Message, actions: string[]): string | undefined;
  ask(tone: Tone, what: string | Message, actions: string[]): string | undefined;
  askText(title: string, value: string): string | undefined;
  /** Lines go by their number. `active`: -1 is none of them, and null is where a list begins by itself. */
  pick(lines: Choice[], options: ReturnType<typeof list>, active: number | null): { line?: number; button?: string } | undefined;
  pickMany(lines: Choice[], options: ReturnType<typeof list>): number[] | undefined;
  chooseFiles(question: FilesQuestion): string[] | undefined;
  openFile(file: string, line?: number, toRead?: boolean): void;
  showFolder(folder: string): void;
  showInFinder(file: string): void;
  showChanges(title: string, files: ChangedFile[]): void;
  openOutside(url: string): boolean;
  copy(text: string): void;
  /** Ends with a message of its own. */
  progress(title: string, how?: Progress): void;
}

interface Waiting {
  done(answer: unknown): void;
  at?(line: number): void;
  stop?(): void;
}

/** The questions of one chat for the user at the other window. */
export class AskingThere {
  private readonly waiting = new Map<number, Waiting>();
  private lastId = 0;
  private isOver = false;

  constructor(private readonly send: (message: FromRunner) => void) {}

  private call<K extends keyof Calls>(name: K, args: Parameters<Calls[K]>, more: Omit<Waiting, 'done'> = {}): Promise<ReturnType<Calls[K]> | undefined> {
    if (this.isOver) return Promise.resolve(undefined);
    const id = ++this.lastId;
    return new Promise((resolve) => {
      this.waiting.set(id, { ...more, done: resolve as (answer: unknown) => void });
      this.send({ type: 'call', id, name, args });
    });
  }

  heard(message: FromWatcher): void {
    if (message.type === 'at') return this.waiting.get(message.id)?.at?.(message.line);
    if (message.type === 'stop') return this.waiting.get(message.id)?.stop?.();
    if (message.type !== 'answer') return;
    const waiting = this.waiting.get(message.id);
    this.waiting.delete(message.id);
    waiting?.done(message.answer);
  }

  /** The other window is gone, so nobody answers any more. That is the same as closing each question. */
  over(): void {
    this.isOver = true;
    const all = [...this.waiting.values()];
    this.waiting.clear();
    for (const w of all) {
      w.stop?.();
      w.done(undefined);
    }
  }

  /** The app of this window, but its questions and all it shows go to the other one. */
  host(mine: Host): Host {
    const theirs: Partial<Host> = {
      showError: (text) => void this.call('tell', ['error', text, []]),
      tell: (tone, what, ...actions) => this.call('tell', [tone, what, actions]),
      ask: (tone, what, ...actions) => this.call('ask', [tone, what, actions]),
      askText: (title, value) => this.call('askText', [title, value]),
      pick: async (items, options) => {
        const active = 'active' in options ? items.findIndex((i) => i === options.active) : null;
        const answer = await this.call('pick', [items.map(line), list(options as never), active], { at: (n) => items[n] && options.onActive?.(items[n]) });
        return answer && { ...(answer.line !== undefined && { item: items[answer.line] }), ...(answer.button !== undefined && { button: answer.button }) };
      },
      pickMany: async (items, options) => (await this.call('pickMany', [items.map(line), list(options as never)]))?.flatMap((n) => items[n] ?? []),
      chooseFiles: (question) => this.call('chooseFiles', [question]),
      progress: async (title, work, how) => {
        const stop = new AbortController();
        void this.call('progress', [title, how], { stop: () => stop.abort() });
        const id = this.lastId;
        try {
          return await work(stop.signal);
        } finally {
          this.waiting.delete(id);
          this.send({ type: 'done', id });
        }
      },
      openFile: (file, at, toRead) => this.call('openFile', [file, at, toRead]) as Promise<void>,
      showFolder: (folder) => this.call('showFolder', [folder]) as Promise<void>,
      showInFinder: (file) => this.call('showInFinder', [file]) as Promise<void>,
      showChanges: (title, files) => this.call('showChanges', [title, files]) as Promise<void>,
      openOutside: async (url) => (await this.call('openOutside', [url])) ?? false,
      copy: (text) => void this.call('copy', [text]),
    };
    return Object.assign(Object.create(mine) as Host, theirs);
  }
}

/** The other end: asks and shows it here. */
export class AnsweringHere {
  private readonly ends = new Map<number, () => void>();

  constructor(
    private readonly host: () => Host,
    private readonly send: (message: FromWatcher) => void,
  ) {}

  heard(message: FromRunner): void {
    if (message.type === 'done') {
      this.ends.get(message.id)?.();
      this.ends.delete(message.id);
    }
    if (message.type !== 'call' || !Object.hasOwn(this.does, message.name)) return;
    const { id, name, args } = message;
    const run = this.does[name as keyof Calls] as (id: number, ...args: unknown[]) => PromiseLike<unknown>;
    // One that fails is like one that the user closed.
    const answer = (value?: unknown) => this.send({ type: 'answer', id, answer: value });
    Promise.resolve()
      .then(() => run(id, ...args))
      .then(answer, () => answer());
  }

  over(): void {
    for (const end of this.ends.values()) end();
    this.ends.clear();
  }

  private readonly does: { [K in keyof Calls]: (id: number, ...args: Parameters<Calls[K]>) => PromiseLike<ReturnType<Calls[K]> | undefined | void> } = {
    tell: (_, tone, what, actions) => this.host().tell(tone, what, ...actions),
    ask: (_, tone, what, actions) => this.host().ask(tone, what, ...actions),
    askText: (_, title, value) => this.host().askText(title, value),
    pick: async (id, lines, options, active) => {
      const picked = await this.host().pick(lines, {
        ...options,
        ...(active !== null && { active: lines[active] }),
        onActive: (item) => this.send({ type: 'at', id, line: lines.indexOf(item) }),
      });
      return picked && { ...(picked.item && { line: lines.indexOf(picked.item) }), ...(picked.button !== undefined && { button: picked.button }) };
    },
    pickMany: async (_, lines, options) => (await this.host().pickMany(lines, options))?.map((item) => lines.indexOf(item)),
    chooseFiles: (_, question) => this.host().chooseFiles(question),
    openFile: (_, file, line, toRead) => this.host().openFile(file, line ?? undefined, toRead ?? undefined),
    showFolder: (_, folder) => this.host().showFolder(folder),
    showInFinder: (_, file) => this.host().showInFinder(file),
    showChanges: (_, title, files) => this.host().showChanges(title, files),
    openOutside: (_, url) => this.host().openOutside(url),
    copy: async (_, text) => this.host().copy(text),
    progress: (id, title, how) =>
      this.host().progress(
        title,
        (stop) => {
          stop.addEventListener('abort', () => this.send({ type: 'stop', id }), { once: true });
          return new Promise<void>((end) => this.ends.set(id, end));
        },
        how ?? undefined,
      ),
  };
}
