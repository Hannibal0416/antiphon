import type { PermissionReply, PermissionRequest } from './agent';
import { wholeCommand } from './wholeCommand';
import { parsePermission, parseReply, speakableQuestion, type Answers, type AskView, type PermissionAnswer, type Question } from '@antiphon/shared/agents/common/asks';

/** Shows a non-voice way to answer a permission request (e.g. a notification). */
export type PermissionUi = (message: string, detail: string, always?: string) => Promise<PermissionAnswer | undefined>;

interface AskBase {
  /** Changes every time something new is put to the user. */
  id: number;
  /** Who asked. */
  session: unknown;
}
interface PermissionAsk extends AskBase {
  kind: 'permission';
  request: PermissionRequest;
  resolve: (reply: PermissionReply) => void;
}
interface QuestionAsk extends AskBase {
  kind: 'question';
  questions: Question[];
  /** The question being asked now. */
  index: number;
  answers: Answers;
  resolve: (answers: Answers | undefined) => void;
}
type Ask = PermissionAsk | QuestionAsk;

/** Shows proposed file edits as diffs the user can change before accepting. */
export interface EditReviewer {
  /** False if this request isn't an edit that can be shown. */
  open(id: number, toolName: string, input: Record<string, unknown>, cwd: string): boolean;
  /** The request is over; says what the user did to the edit. */
  finish(id: number): { input?: Record<string, unknown>; empty?: boolean };
}

/** What the queue needs from the conversation. */
export interface AskHost {
  /** Who asks, such as "Claude". */
  agent(): string;
  /** Shows what is being asked, or nothing any more. */
  show(ask: AskView | undefined): void;
  notify: PermissionUi;
  info(text: string): void;
  /** Reads aloud, in voice mode. */
  speak(text: string): void;
  /** Reads aloud, or shows it as a note in text mode. */
  say(text: string): void;
  /** Stops reading aloud. */
  silence(): void;
  /** Reads out what is left of the reply. */
  finishSentence(): void;
  /** Whether questions are read aloud at the moment. */
  speaking(): boolean;
  dropRecording(): void;
  changed(): void;
  cwd(): string;
}

/** Never the same in two conversations: the diffs of all of them are found by it. */
let lastAskId = 0;

/** Permission requests and multiple-choice questions, put to the user one at a time. */
export class AskQueue {
  reviewer: EditReviewer | undefined;
  /** Only the first has been put to the user. Subagents can ask at the same time. */
  private waiting: Ask[] = [];
  /** ID of what was being asked when the last recording ended, i.e. what a spoken "yes" was about. */
  private heardFor: number | undefined;
  /** Hints that are read aloud only the first time. */
  private readonly hinted = new Set<string>();

  constructor(private readonly host: AskHost) {}

  /** True while the user is being asked something. */
  get pending(): boolean {
    return this.waiting.length > 0;
  }

  /** What the user is being asked now, for an answer from outside VS Code. */
  get open(): AskView | undefined {
    const ask = this.current;
    if (ask?.kind === 'question') return { kind: 'question', id: ask.id, number: ask.index + 1, total: ask.questions.length, ...ask.questions[ask.index] };
    return ask && { kind: 'permission', id: ask.id, title: '', detail: '', command: this.commandOf(ask.request) };
  }

  private commandOf({ isCommand, input }: PermissionRequest): string | undefined {
    return isCommand ? wholeCommand(input, this.host.cwd()) : undefined;
  }

  private get current(): Ask | undefined {
    return this.waiting[0];
  }

  /** The user stopped talking; what they said is about the question being asked now. If they sit far away, that is the last one they saw. */
  recordingEnded(about = this.current?.id): void {
    this.heardFor = about;
  }

  askPermission(session: unknown, request: PermissionRequest, signal: AbortSignal): Promise<PermissionReply> {
    if (signal.aborted) return Promise.resolve({ answer: 'no' });
    return new Promise((resolve) => this.enqueueAsk({ kind: 'permission', id: 0, session, request, resolve }, signal));
  }

  askQuestions(session: unknown, questions: Question[], signal: AbortSignal): Promise<Answers | undefined> {
    if (signal.aborted || !questions.length) return Promise.resolve(undefined);
    return new Promise((resolve) => this.enqueueAsk({ kind: 'question', id: 0, session, questions, index: 0, answers: {}, resolve }, signal));
  }

  private enqueueAsk(ask: Ask, signal: AbortSignal): void {
    this.waiting.push(ask);
    signal.addEventListener('abort', () => this.withdrawAsk(ask), { once: true });
    if (this.current === ask) this.showAsk(ask);
  }

  /** Puts a request, or its next question, to the user: on screen, and aloud in voice mode. */
  private showAsk(ask: Ask): void {
    ask.id = ++lastAskId;
    // Finish what was being said first, or the question would be read before it.
    this.host.finishSentence();
    if (ask.kind === 'question') {
      const q = ask.questions[ask.index];
      this.host.show({ kind: 'question', id: ask.id, number: ask.index + 1, total: ask.questions.length, ...q } satisfies AskView);
      this.host.speak(speakableQuestion(q) + this.hint('question', ' You can also answer in your own words.'));
      this.host.changed();
      return;
    }
    const { id } = ask;
    const { tool, input, action, detail, always, by } = ask.request;
    const title = `${by ?? this.host.agent()} wants to ${action}.`;
    const diff = this.reviewer?.open(id, tool, input, this.host.cwd()) ?? false;
    this.host.show({ kind: 'permission', id, title, detail, always, diff, command: this.commandOf(ask.request) } satisfies AskView);
    this.host.info(`Permission needed: ${tool}${detail ? ` — ${detail}` : ''}`);
    this.host.speak(`${by ? `${by} would` : "I'd"} like to ${action}. Should I go ahead?${always ? this.hint('always', ' You can also say "always allow".') : ''}`);
    this.host.changed();
    void this.host.notify(title, detail, always).then((answer) => {
      if (answer) this.answerPermission(id, answer);
    });
  }

  private hint(name: string, text: string): string {
    if (this.hinted.has(name) || !this.host.speaking()) return '';
    this.hinted.add(name);
    return text;
  }

  /** After an answer: show whatever is waiting next. */
  private showNextAsk(): void {
    const next = this.current;
    if (next) {
      this.host.dropRecording(); // don't let words meant for the last question answer this one
      this.showAsk(next);
    } else {
      this.host.show(undefined);
      this.host.changed();
    }
  }

  /** A spoken or typed reply. */
  answerInWords(text: string, spoken: boolean): void {
    const ask = this.current;
    if (!ask) return;
    // Words said before this question came up were meant for something else.
    const forThis = !spoken || this.heardFor === ask.id;
    if (ask.kind === 'question') {
      const q = ask.questions[ask.index];
      const reply = forThis ? parseReply(text, q) : undefined;
      if (reply?.type === 'answer') return this.answerQuestion(ask.id, reply.text);
      if (reply?.type === 'skip') return this.answerQuestion(ask.id, undefined);
      return this.host.say(speakableQuestion(q));
    }
    const answer = forThis ? parsePermission(text) : undefined;
    if (answer === 'always' && !ask.request.always) return this.host.say('I can only allow this one time. Should I go ahead?');
    if (answer === 'unclear') {
      return this.host.say(ask.request.always ? 'Do you want me to always allow this? Say "always allow", yes, or no.' : 'Should I go ahead? Please say yes or no.');
    }
    if (answer) return this.answerPermission(ask.id, answer);
    this.host.say('Sorry, should I go ahead? Please say yes or no.');
  }

  /** Answers a permission request, unless it is no longer the one being asked. */
  answerPermission(id: number, answer: PermissionAnswer): void {
    const ask = this.current;
    if (ask?.kind !== 'permission' || ask.id !== id) return;
    if (answer === 'always' && !ask.request.always) return;
    this.waiting.shift();
    this.host.silence(); // it may still be reading the question
    const { input, empty } = this.reviewer?.finish(id) ?? {};
    if (empty) answer = 'no'; // every change was undone, so there is nothing left to allow
    ask.resolve({ answer, input });
    const allowed = input ? 'Allowed, with your changes.' : 'Allowed.';
    this.host.info(answer === 'no' ? 'Declined.' : answer === 'always' ? `${allowed} From now on: ${ask.request.always}.` : allowed);
    if (answer === 'always') this.host.speak("Okay, I won't ask about that again.");
    this.showNextAsk();
  }

  /** Answers the question being asked; undefined skips it and any that follow. */
  answerQuestion(id: number, answer: string | undefined): void {
    const ask = this.current;
    if (ask?.kind !== 'question' || ask.id !== id) return;
    this.host.silence();
    if (answer !== undefined) {
      const q = ask.questions[ask.index];
      ask.answers[q.question] = answer;
      this.host.info(`${q.header || q.question}: ${answer}`);
      ask.index++;
    } else {
      this.host.info('Question skipped.');
    }
    if (answer === undefined || ask.index === ask.questions.length) {
      this.waiting.shift();
      ask.resolve(answer === undefined ? undefined : ask.answers);
    }
    this.showNextAsk();
  }

  private decline(ask: Ask): void {
    if (ask.kind === 'question') return ask.resolve(undefined);
    if (ask.id) this.reviewer?.finish(ask.id);
    ask.resolve({ answer: 'no' });
  }

  /** Declines everything still waiting, or only what one session asked. */
  declineAll(session?: unknown): void {
    const declined = this.waiting.filter((a) => !session || a.session === session);
    if (!declined.length) return;
    const first = this.current;
    this.waiting = this.waiting.filter((a) => !declined.includes(a));
    for (const a of declined) this.decline(a);
    this.host.info('Declined.');
    if (this.current !== first) this.showNextAsk();
  }

  /** The agent no longer needs the answer. */
  private withdrawAsk(ask: Ask): void {
    if (!this.waiting.includes(ask)) return;
    const wasShown = this.current === ask;
    this.waiting = this.waiting.filter((a) => a !== ask);
    this.decline(ask);
    if (wasShown) this.showNextAsk();
  }
}
