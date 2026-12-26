import { randomUUID } from 'node:crypto';
import type { Conversation } from '../conversation';
import { MESSENGERS, type Messenger, type MessengerId } from '../messengers/api';
import type { From, Letter } from '../live/mail';
import type { LiveChat } from '../live/registry';
import { errMessage } from '../util';
import type { AskPlace } from '../workflows/api';

/** A chat that was used from the remote chat asks its questions there for this long after the last message. */
const DRIVEN_MS = 60 * 60_000;
/** Long answers read badly on a phone; the rest is in VS Code. */
const MAX_REPLY = 3500;

/** A chat of this window, as the desk sees it. */
export interface DeskChat {
  /** The same object for as long as the chat is open, which its id is kept for. */
  key: object;
  title: string;
  agent: string;
  model: string;
  /** Undefined if nothing was done with it yet; using it from outside opens it. */
  opened?: Conversation;
  open(): Conversation;
}

export interface DeskHost {
  project: string;
  chats(): DeskChat[];
  /** A new chat tab in this window. */
  newChat(): DeskChat;
  messenger(on: MessengerId): Promise<Pick<Messenger, 'post'>>;
  /** Asks an assistant of this project, as the user asks it, and keeps the notes it wants to remember. */
  ask(name: string, text: string, from: From): Promise<{ text: string; remember: string[] }>;
  /** Resumes a run of this window, with another model or agent if `with` names one. Says what was done. */
  resume(run: string, withWhat?: string): Promise<string>;
  /** Starts a schedule now. Says what was done. */
  runSchedule(id: string): Promise<string>;
  /** The remote chat now: a letter from another one is old. */
  place(): AskPlace | undefined;
  /** The router picks the chat that was just opened. */
  picked(chat: { window: string; chat: string; title: string }): void;
  window: string;
  problem(text: string): void;
  /** The chats changed: the other windows are told at once, or the router would not know a new chat for a few seconds. */
  changed?(): void;
}

interface Driven {
  from: From;
  until: number;
  /** What the agent said since the last message from outside. */
  said: string;
  /** It waits for the end of the turn to post the answer. */
  replying: boolean;
  /** Messages that came while it was busy, the oldest first. */
  queue: string[];
  title: string;
  /** When the last message was typed in, to notice a turn that ended without its event. */
  sentAt: number;
  /** How many messages have gone in, so that only the last one sets when it went in. */
  sends: number;
}

/** A chat that has been idle this long after a message from outside is done, also if its end of turn was missed. */
const SETTLE_MS = 10_000;

/**
 * The window's side of the remote chat: takes what the router dropped in this window's mail, types it into the chat it
 * is for, and posts the agent's answer when the turn ends. Permissions are never given from there: they wait in VS Code.
 */
export class RemoteDesk {
  private readonly ids = new WeakMap<object, string>();
  private readonly driven = new Map<Conversation, Driven>();
  private readonly followed = new WeakSet<Conversation>();

  constructor(private readonly host: DeskHost) {}

  /** For the live registry. */
  chats(): LiveChat[] {
    return this.host.chats().map((c) => ({
      id: this.idOf(c.key),
      title: c.title,
      agent: c.agent,
      model: c.model,
      busy: !!c.opened?.busy,
      waiting: !!c.opened?.waitingForAnswer,
    }));
  }

  /** Where a chat that is used from outside asks a question, for `AskOutside`. */
  placeOf(c: Conversation): AskPlace | undefined {
    const d = this.driven.get(c);
    if (!d || d.until < Date.now()) return undefined;
    return { on: d.from.on, channel: d.from.channel, name: 'the remote chat', person: d.from.person, personName: 'you' };
  }

  async receive(letter: Letter): Promise<void> {
    const place = this.host.place();
    // The user chose another chat or person since it was sent.
    if (!place || place.on !== letter.from.on || place.channel !== letter.from.channel || place.person !== letter.from.person) return;
    try {
      await this.handle(letter);
    } catch (err) {
      await this.post(letter.from, `That didn't work: ${errMessage(err)}`);
    }
  }

  private async handle(letter: Letter): Promise<void> {
    const { from } = letter;
    switch (letter.kind) {
      case 'say': {
        const chat = this.host.chats().find((c) => this.idOf(c.key) === letter.chat);
        if (!chat) return this.post(from, 'That chat was closed. /sessions lists the open ones.');
        return this.say(chat, letter.text, from);
      }
      case 'new': {
        const chat = this.host.newChat();
        const id = this.idOf(chat.key);
        this.host.changed?.();
        this.host.picked({ window: this.host.window, chat: id, title: chat.title });
        return this.post(from, `Opened a new chat in ${this.host.project || 'this window'}, and picked it. Write what you want it to do.`);
      }
      case 'ask': {
        const answer = await this.host.ask(letter.assistant, letter.text, from);
        const kept = answer.remember.length ? `\n\nIt keeps in mind:\n${answer.remember.map((n) => `- ${n}`).join('\n')}` : '';
        return this.post(from, `[${this.host.project} · ${letter.assistant}]\n\n${cut(answer.text)}${kept}`);
      }
      case 'resume':
        return this.post(from, await this.host.resume(letter.run, letter.with));
      case 'schedule':
        return this.post(from, await this.host.runSchedule(letter.schedule));
    }
  }

  /** Types it into the chat now, or after the turn that goes on. */
  private async say(chat: DeskChat, text: string, from: From): Promise<void> {
    const c = chat.opened ?? chat.open();
    c.title = chat.title;
    this.follow(c, chat);
    const d = this.driven.get(c) ?? { from, until: 0, said: '', replying: false, queue: [], title: chat.title, sentAt: 0, sends: 0 };
    d.from = from;
    d.title = chat.title;
    d.until = Date.now() + DRIVEN_MS;
    this.driven.set(c, d);
    if (c.busy || c.waitingForAnswer || d.replying) {
      d.queue.push(text);
      return;
    }
    await this.send(c, d, text);
  }

  private async send(c: Conversation, d: Driven, text: string): Promise<void> {
    d.said = '';
    d.replying = true;
    // Not settled while it is still going in: a first message can take a while to start the agent, and the chat is not
    // busy until it has.
    d.sentAt = Infinity;
    const mine = ++d.sends;
    try {
      // Not as a command of the agent: a stranger's "/clear" must not reach it, and the user is away from the Mac.
      await c.sendText(text.startsWith('/') ? `From my phone: ${text}` : text);
      // A later message may have gone in meanwhile, and that one is not in yet.
      if (d.sends === mine) d.sentAt = Date.now();
    } catch (err) {
      if (d.sends === mine) d.replying = false;
      await this.post(d.from, `It could not take that: ${errMessage(err)}`);
    }
  }

  private follow(c: Conversation, chat: DeskChat): void {
    if (this.followed.has(c)) return;
    this.followed.add(c);
    c.on('assistantText', (text: string) => {
      const d = this.driven.get(c);
      if (d?.replying) d.said += text;
    });
    c.on('assistantEnd', () => {
      // Its state settles after the event.
      setTimeout(() => void this.ended(c));
    });
    c.on('disposed', () => this.driven.delete(c));
  }

  /**
   * Every few seconds: a chat that is idle again, a while after a message from outside, has finished, also if its end
   * of turn never came, as when the turn failed. Otherwise the remote chat would wait for it, and its queue, forever.
   */
  tick(now = Date.now()): void {
    for (const [c, d] of this.driven) if (d.replying && !c.busy && !c.waitingForAnswer && now - d.sentAt > SETTLE_MS) void this.ended(c);
  }

  private async ended(c: Conversation): Promise<void> {
    const d = this.driven.get(c);
    if (!d) return;
    if (d.replying && !c.busy) {
      d.replying = false;
      const said = d.said.trim() || 'It finished without saying anything.';
      await this.post(d.from, `[${this.host.project || 'no folder'} · ${d.title}]\n\n${cut(said)}`);
    }
    const next = d.queue.shift();
    if (next !== undefined && !c.busy && !c.waitingForAnswer) await this.send(c, d, next);
  }

  private async post(from: From, text: string): Promise<void> {
    try {
      await (await this.host.messenger(from.on)).post(from.channel, text);
    } catch (err) {
      this.host.problem(`The remote chat in ${MESSENGERS[from.on]}: ${errMessage(err)}`);
    }
  }

  private idOf(key: object): string {
    let id = this.ids.get(key);
    if (!id) {
      id = randomUUID().slice(0, 8);
      this.ids.set(key, id);
    }
    return id;
  }
}

function cut(text: string): string {
  return text.length > MAX_REPLY ? `${text.slice(0, MAX_REPLY)}…\n\nThe rest is in VS Code.` : text;
}
