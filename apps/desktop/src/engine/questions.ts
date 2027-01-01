import type { Choice, Host, ListButton, ListOptions, Message, Progress, SecretQuestion } from '@antiphon/core/host';
import type { Answer, DeskLine, DeskWork, EngineEvent, Question, Tone } from '@antiphon/shared/desk/messages';

type Asks = Pick<Host, 'askSecret' | 'showError' | 'tell' | 'ask' | 'askText' | 'pick' | 'pickMany' | 'progress'>;

interface Waiting {
  done(answer: Answer): void;
  /** Where the user is in a list, or what they typed so far. */
  at?(p: { line?: number; typed?: string }): void;
}

const button = ({ id, icon, tooltip }: ListButton) => ({ id, icon, tooltip });
const line = ({ label, icon, description, detail, heading, buttons }: Choice): DeskLine => ({ label, icon, description, detail, heading, ...(buttons && { buttons: buttons.map(button) }) });
const said = (what: string | Message): Message => (typeof what === 'string' ? { text: what } : what);

/** The questions of `Host`, which the desk draws. */
export class Questions implements Asks {
  private readonly waiting = new Map<number, Waiting>();
  private readonly stops = new Map<number, AbortController>();
  private work: DeskWork[] = [];

  constructor(
    private readonly send: (event: Extract<EngineEvent, { type: 'question' | 'wrong' | 'work' }>) => void,
    private lastId = 0,
  ) {}

  private put(question: Question, at?: (id: number, p: { line?: number; typed?: string }) => void): Promise<Answer> {
    const id = ++this.lastId;
    return new Promise((done) => {
      this.waiting.set(id, { done, at: at && ((p) => at(id, p)) });
      this.send({ type: 'question', id, question });
    });
  }

  /** The user answered, or closed it. */
  answer(id: number, answer: Answer): void {
    const w = this.waiting.get(id);
    this.waiting.delete(id);
    w?.done(answer);
  }

  at(id: number, p: { line?: number; typed?: string }): void {
    this.waiting.get(id)?.at?.(p);
  }

  askSecret = async ({ title, prompt, placeHolder, problem }: SecretQuestion): Promise<string | undefined> => {
    const answer = await this.put({ kind: 'secret', title, prompt, placeHolder }, (id, { typed = '' }) => this.send({ type: 'wrong', id, text: problem(typed) }));
    // The desk doesn't let the user send one with a problem, but it can be a moment behind.
    return typeof answer === 'string' && !problem(answer) ? answer : undefined;
  };

  showError = (text: string): void => void this.tell('error', text);

  tell = (tone: Tone, what: string | Message, ...actions: string[]): Promise<string | undefined> => this.oneOf(actions, { kind: 'tell', tone, ...said(what), actions });

  ask = (tone: Tone, what: string | Message, ...actions: string[]): Promise<string | undefined> => this.oneOf(actions, { kind: 'ask', tone, ...said(what), actions });

  private async oneOf(actions: string[], question: Question): Promise<string | undefined> {
    const answer = await this.put(question);
    return actions.find((a) => a === answer);
  }

  askText = async (title: string, value: string): Promise<string | undefined> => {
    const answer = await this.put({ kind: 'text', title, value });
    return typeof answer === 'string' ? answer : undefined;
  };

  pick = async <T extends Choice>(items: T[], o: ListOptions<T>): Promise<{ item?: T; button?: string } | undefined> => {
    const { title, placeHolder, matchOnDescription, matchOnDetail, onActive, buttons } = o;
    // One that isn't there any more means none, and without any the list begins with the first one.
    const active = 'active' in o ? items.findIndex((i) => i === o.active) : undefined;
    const answer = await this.put(
      {
        kind: 'pick',
        title,
        placeHolder,
        lines: items.map(line),
        matchOnDescription,
        matchOnDetail,
        active: active === -1 ? null : active,
        follows: !!onActive,
        ...(buttons && { buttons: buttons.map(button) }),
      },
      (_, { line: at }) => at !== undefined && items[at] && onActive?.(items[at]),
    );
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return undefined;
    return { ...(answer.line !== undefined && { item: items[answer.line] }), ...(answer.button !== undefined && { button: answer.button }) };
  };

  pickMany = async <T extends Choice>(items: T[], { title, placeHolder, matchOnDescription, matchOnDetail }: ListOptions<T>): Promise<T[] | undefined> => {
    const answer = await this.put({ kind: 'pick', many: true, title, placeHolder, lines: items.map(line), matchOnDescription, matchOnDetail });
    return Array.isArray(answer) ? answer.flatMap((i) => items[i] ?? []) : undefined;
  };

  progress = async <T>(title: string, work: (stop: AbortSignal) => PromiseLike<T>, { canStop = false }: Progress = {}): Promise<T> => {
    const id = ++this.lastId;
    const stop = new AbortController();
    if (canStop) this.stops.set(id, stop);
    this.setWork([...this.work, { id, title, canStop }]);
    try {
      return await work(stop.signal);
    } finally {
      this.stops.delete(id);
      this.setWork(this.work.filter((w) => w.id !== id));
    }
  };

  stopWork(id: number): void {
    this.stops.get(id)?.abort();
  }

  private setWork(work: DeskWork[]): void {
    this.work = work;
    this.send({ type: 'work', work });
  }
}
