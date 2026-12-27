import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { parseReply, type AskView } from '@antiphon/shared/agents/common/asks';
import type { Conversation } from '../conversation';
import { heardText, judge, setHeard } from '../runs/spokenAnswer';
import { MESSENGERS, type Messenger, type MessengerId } from '@antiphon/shared/messengers/api';
import type { LiveChat } from '../live/registry';
import { errMessage, sleep, tilde } from '../util';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import { commandsFor } from './commands';
import { endLetters, isOpening, openedChat, passOn, takeLetters, type From, type LedgerFile, type Listed, type Reopen, type Sent, type Tell } from './ledger';
import { postWith, quoted } from './router';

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
  /** Whether it is used from a chat app now, so that its agent may suggest a workflow, see `TeamChoice.suggest`. */
  usedOutside?(isUsed: boolean): void;
}

/** A picture for the remote chat: its file, which is deleted once it is sent, and the words with it. Without one, only the words. */
export interface Picture {
  file?: string;
  text: string;
}

export interface DeskHost {
  project: string;
  chats(): DeskChat[];
  /** A new chat tab in this window. */
  newChat(): DeskChat;
  /** Opens a conversation from before in a new tab, as after a reload. */
  reopen(chat: Reopen): Promise<DeskChat>;
  /** The window as it looks now, if the user allowed that. */
  screenshot(): Promise<Picture>;
  /** What all windows know about the remote chat. */
  ledger: LedgerFile;
  messenger(on: MessengerId): Promise<Pick<Messenger, 'post' | 'postPicture'>>;
  /** The folder of a project for /newcode, made if it isn't there. Throws in words for the user if it can't be. */
  makeProject(name: string): { folder: string; isNew: boolean };
  /** In a VS Code window of its own. */
  openProject(folder: string): Promise<void>;
  /** The window that has this folder open and runs Antiphon, also if it is this one. */
  windowWith(folder: string): string | undefined;
  /** How often to look for a window that was just opened, and for how long, in ms. */
  openWait?: { every: number; for: number };
  /** Asks an assistant of this project, as the user asks it, and keeps the notes it wants to remember. */
  ask(name: string, text: string, from: From): Promise<{ text: string; remember: string[] }>;
  /** Resumes a run of this window, with another model or agent if `with` names one. Says what was done. */
  resume(run: string, withWhat?: string): Promise<string>;
  /** Starts a schedule now. Says what was done. */
  runSchedule(id: string): Promise<string>;
  /** The remote chat now: a letter from another one is old. */
  place(): AskPlace | undefined;
  window: string;
  folder: string;
  problem(text: string): void;
  /** The user answered the question of a chat with a plain message. */
  answered?(c: Conversation, answer: string): void;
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
  queue: { id: string; text: string }[];
  /** The messages that the answer of this turn is for. */
  ids: string[];
  title: string;
  /** When the last message was typed in, to notice a turn that ended without its event. */
  sentAt: number;
  /** So many messages from outside go in just now, so a message that the chat reports is not from VS Code. */
  sending?: number;
  /** Tells the chat that it isn't used from outside any more. */
  over(): void;
  /** How many messages have gone in, so that only the last one sets when it went in. */
  sends: number;
}

/** A new window has this long to say that Antiphon runs in it. It takes some seconds, more when the Mac is busy. */
const OPEN_WAIT = { every: 1000, for: 60_000 };

/** A chat that has been idle this long after a message from outside is done, also if its end of turn was missed. */
const SETTLE_MS = 10_000;

/**
 * The window's side of the remote chat: takes the letters in the ledger that are for this window, types it into the chat it
 * is for, and posts the agent's answer when the turn ends. Permissions are never given from there: they wait in VS Code.
 */
export class RemoteDesk {
  private readonly ids = new WeakMap<object, string>();
  private readonly driven = new Map<Conversation, Driven>();
  private readonly followed = new WeakSet<Conversation>();
  private closing = false;
  /** What goes to one chat goes in one after the other. */
  private readonly lanes = new Map<string, Promise<void>>();

  constructor(private readonly host: DeskHost) {}

  /** For the live registry. */
  chats(): LiveChat[] {
    return this.host.chats().map((c) => this.live(c));
  }

  private live(c: DeskChat): LiveChat {
    const session = c.opened?.savedSessionId;
    return {
      id: this.idOf(c.key),
      title: c.title,
      agent: c.agent,
      model: c.model,
      busy: !!c.opened?.busy,
      waiting: !!c.opened?.waitingForAnswer,
      ...(session && { session, agentId: c.opened!.agent.id, cwd: c.opened!.workingDir }),
    };
  }

  /** Where a chat that is used from outside asks a question, for `AskOutside`. */
  placeOf(c: Conversation): AskPlace | undefined {
    const d = this.driven.get(c);
    if (!d || d.until < Date.now()) return undefined;
    return { on: d.from.on, channel: d.from.channel, name: 'the remote chat', person: d.from.person, personName: 'you' };
  }

  /** The id of a chat that is used from outside. */
  chatId(c: Conversation): string | undefined {
    const chat = this.driven.has(c) ? this.host.chats().find((x) => x.opened === c) : undefined;
    return chat && this.idOf(chat.key);
  }

  /**
   * Plain messages go to this chat now, so its question can say that a number is enough. A list that was shown before
   * the question doesn't take the number then.
   */
  isPicked(c: Conversation): boolean {
    const id = this.chatId(c);
    let isIt = false;
    this.host.ledger.change((l) => {
      isIt = !!id && !l.with && !!l.pick && !isOpening(l.pick) && l.pick.window === this.host.window && l.pick.chat === id;
      return isIt && l.choosing ? { ...l, choosing: undefined } : undefined;
    });
    return isIt;
  }

  /**
   * Takes what is for this window. They are marked as taken before anything is done with them, so nothing is done twice.
   * It doesn't wait until they are done: an assistant can take minutes, and this window may read the messenger for all.
   */
  collect(): void {
    for (const s of takeLetters(this.host.ledger, this.host.window)) {
      const { letter } = s;
      const lane = letter.kind === 'say' ? letter.chat || letter.reopen!.session : letter.kind === 'ask' ? `ask ${letter.assistant}` : s.id;
      const work = (this.lanes.get(lane) ?? Promise.resolve()).then(() => this.receive(s)).catch((err: unknown) => this.host.problem(`The remote chat: ${errMessage(err)}`));
      this.lanes.set(lane, work);
      void work.then(() => this.lanes.get(lane) === work && this.lanes.delete(lane));
    }
  }

  async receive({ id, letter }: Pick<Sent, 'id' | 'letter'>): Promise<void> {
    // The user chose another chat or person since it was sent.
    if (!this.isCurrent(letter.from)) return endLetters(this.host.ledger, [id]);
    try {
      await this.handle(id, letter);
    } catch (err) {
      await this.answer(
        letter.from,
        [id],
        letter.kind === 'new'
          ? `No new chat could be opened: ${errMessage(err)}`
          : letter.kind === 'newcode'
            ? `${letter.project} was not opened: ${errMessage(err)}`
            : `That didn't work: ${errMessage(err)}`,
      );
    }
  }

  /** Whether that is still the remote chat. */
  private isCurrent(from: From): boolean {
    const place = this.host.place();
    return !!place && place.on === from.on && place.channel === from.channel && place.person === from.person;
  }

  private async handle(id: string, letter: Sent['letter']): Promise<void> {
    const { from } = letter;
    switch (letter.kind) {
      case 'say': {
        const { reopen } = letter;
        const chat = this.host.chats().find((c) => this.idOf(c.key) === letter.chat || (reopen && c.opened?.savedSessionId === reopen.session)) ?? (reopen && (await this.host.reopen(reopen)));
        if (!chat) return this.answer(from, [id], `${quoted(letter.text)} didn’t arrive: that chat was just closed. /sessions lists the open ones.`);
        if (reopen) this.host.changed?.();
        return this.say(chat, id, letter.text, from, letter.spoken);
      }
      case 'new': {
        const chat = this.host.newChat();
        const opened = openedChat(this.host.ledger, id, this.listed(chat));
        this.host.changed?.();
        if (letter.asked && opened) await this.answer(from, [], `Opened a new chat in ${this.host.project || 'this window'}. ${openedText(opened)}`);
        return;
      }
      case 'newcode':
        return this.newProject(id, letter.project, from);
      case 'ask': {
        const answer = await this.host.ask(letter.assistant, letter.text, from);
        const kept = answer.remember.length ? `\n\nIt keeps in mind:\n${answer.remember.map((n) => `- ${n}`).join('\n')}` : '';
        return this.answer(from, [id], `[${this.host.project} · ${letter.assistant}]\n\n${cut(answer.text)}${kept}`);
      }
      case 'resume':
        return this.answer(from, [id], await this.host.resume(letter.run, letter.with));
      case 'schedule':
        return this.answer(from, [id], await this.host.runSchedule(letter.schedule));
      case 'screenshot': {
        const { file, text } = await this.host.screenshot();
        return this.answer(from, [id], text, file);
      }
    }
  }

  /**
   * Opens a project, and passes the letter on to its window, which opens the chat. What the user writes meanwhile waits
   * for that. VS Code starts Antiphon only in a folder that the user trusts, and only they can say that, at the Mac: no
   * window can tell another one that it waits for this, so one that says nothing for a while is taken to do so.
   * Meanwhile the user may stop the remote chat or choose another one, and then the old one hears nothing more.
   */
  private async newProject(id: string, name: string, from: From): Promise<void> {
    const { folder, isNew } = this.host.makeProject(name);
    const shown = tilde(folder);
    const isWanted = () => this.isCurrent(from) && this.host.ledger.read().letters.some((s) => s.id === id);
    const { every, for: long } = this.host.openWait ?? OPEN_WAIT;
    const until = Date.now() + long;
    let window = this.host.windowWith(folder);
    if (window) await this.answer(from, [], `${shown} is open already, so I’m opening a new chat there.`);
    else {
      // Not longer than it may take in all, or messages would wait for a command that never comes back.
      let timer: NodeJS.Timeout | undefined;
      const tooLong = new Promise<void>((r) => (timer = setTimeout(r, long)));
      await Promise.race([this.host.openProject(folder), tooLong]).finally(() => clearTimeout(timer));
      const what = isNew ? `I made ${shown} and opened it` : `${shown} was there already. I changed nothing in it and opened it`;
      if (!isWanted()) return endLetters(this.host.ledger, [id]);
      const { pick, with: assistant } = this.host.ledger.read();
      const isNext = isOpening(pick) && pick.opening === id && !assistant;
      await this.answer(from, [], `${what} in a new VS Code window.${isNext ? ' What you write next goes there once it is ready.' : ''}`);
      while (!(window = this.host.windowWith(folder)) && !this.closing && Date.now() < until && isWanted()) await sleep(every);
    }
    // When this window closes, the next router says so.
    if (this.closing) return;
    if (!isWanted()) return endLetters(this.host.ledger, [id]);
    if (window) return passOn(this.host.ledger, id, this.host.window, { window, letter: { kind: 'new', from, asked: true } });
    const projects = shown.slice(0, shown.lastIndexOf('/')) || '/';
    await this.answer(
      from,
      [id],
      [
        `${shown} is there, but Antiphon doesn’t run in its window yet. VS Code most likely doesn’t trust the folder, and only you can change that, at the Mac, once for all projects in ${projects}. In the new window:`,
        '- If VS Code asks whether you trust the authors, tick the box for the parent folder and say yes.',
        `- If it doesn’t ask, click Restricted Mode at the bottom left. Under Trusted Folders & Workspaces, press Add Folder and choose ${projects}.`,
        `Then write /newcode ${name} again.`,
      ].join('\n\n'),
    );
  }

  private listed(c: DeskChat): Listed {
    const { id, title, session, agentId, cwd } = this.live(c);
    return { window: this.host.window, chat: id, title, project: this.host.project, folder: this.host.folder, ...(session && { session, agent: agentId, cwd }) };
  }

  /** Types it into the chat now, or after the turn that goes on. If the chat asked something, it is the answer. */
  private async say(chat: DeskChat, id: string, text: string, from: From, spoken = false): Promise<void> {
    const c = chat.opened ?? chat.open();
    c.title = chat.title;
    chat.usedOutside?.(true);
    this.follow(c);
    const d = this.driven.get(c) ?? { from, until: 0, said: '', replying: false, queue: [], ids: [], title: chat.title, sentAt: 0, sends: 0, over: () => {} };
    d.from = from;
    d.title = chat.title;
    d.over = () => chat.usedOutside?.(false);
    d.until = Date.now() + DRIVEN_MS;
    this.driven.set(c, d);
    const ask = c.openAsk;
    if (ask?.kind === 'question') return this.reply(c, d, ask, id, text, spoken);
    if (c.busy || c.waitingForAnswer || d.replying) {
      d.queue.push({ id, text });
      // Never from here: what it wants to do could hold anything.
      if (ask) await this.answer(from, [], `[${this.host.project || 'no folder'} · ${chat.title}] waits for a permission, which only VS Code can give. Your message goes in after that.`);
      return;
    }
    await this.send(c, d, id, text);
  }

  /** The answer to a question of the agent, such as "2" or "yes". What it says in the end is posted then. */
  private async reply(c: Conversation, d: Driven, ask: Extract<AskView, { kind: 'question' }>, id: string, text: string, spoken: boolean): Promise<void> {
    const verdict = judge(c, ask, { text, spoken });
    if (verdict.do === 'confirm') {
      setHeard(c, ask, text);
      return this.answer(d.from, [id], `${heardText(ask, text)}\n\nWrite yes, or answer again.`);
    }
    const again = () => {
      setHeard(c, ask, undefined);
      return this.answer(d.from, [id], `**${ask.question}**\n${ask.options.map((o, i) => `${i + 1}. ${o.label}`).join('\n')}`);
    };
    if (verdict.do === 'again') return again();
    const r = parseReply(verdict.text, ask);
    if (r.type === 'repeat') return again();
    setHeard(c, ask, undefined);
    d.ids.push(id);
    if (!d.replying) {
      // The turn was begun in VS Code. From now on the user is here.
      d.said = '';
      d.replying = true;
      d.sentAt = Date.now();
    }
    this.host.answered?.(c, r.type === 'skip' ? 'skipped' : r.text);
    c.answerQuestion(ask.id, r.type === 'skip' ? undefined : r.text);
  }

  private async send(c: Conversation, d: Driven, id: string, text: string): Promise<void> {
    d.said = '';
    d.replying = true;
    d.ids = [...d.ids, id];
    // Not settled while it is still going in: a first message can take a while to start the agent, and the chat is not
    // busy until it has.
    d.sentAt = Infinity;
    const mine = ++d.sends;
    d.sending = (d.sending ?? 0) + 1;
    try {
      // Not as a command of the agent: a stranger's "/clear" must not reach it, and the user is away from the Mac.
      await c.sendText(text.startsWith('/') ? `From my phone: ${text}` : text);
      // A later message may have gone in meanwhile, and that one is not in yet.
      if (d.sends === mine) d.sentAt = Date.now();
    } catch (err) {
      if (d.sends === mine) d.replying = false;
      d.ids = d.ids.filter((x) => x !== id);
      await this.answer(d.from, [id], `It could not take that: ${errMessage(err)}`);
    } finally {
      d.sending!--;
    }
  }

  private follow(c: Conversation): void {
    if (this.followed.has(c)) return;
    this.followed.add(c);
    // Typed or said in VS Code: the user is back, and has the menu of workflows there.
    c.on('user', () => {
      const d = this.driven.get(c);
      if (d && !d.sending) d.over();
    });
    c.on('assistantText', (text: string) => {
      const d = this.driven.get(c);
      if (d?.replying) d.said += text;
    });
    c.on('assistantEnd', () => {
      // Its state settles after the event.
      setTimeout(() => void this.ended(c));
    });
    c.on('disposed', () => {
      const d = this.driven.get(c);
      this.driven.delete(c);
      // When the whole window closes, the next router says so.
      if (!d || this.closing) return;
      const ids = [...d.ids, ...d.queue.map((q) => q.id)];
      if (ids.length) void this.answer(d.from, ids, `[${this.host.project || 'no folder'} · ${d.title}] was closed in VS Code before it answered.`);
    });
  }

  /**
   * Every few seconds: a chat that is idle again, a while after a message from outside, has finished, also if its end
   * of turn never came, as when the turn failed. Otherwise the remote chat would wait for it, and its queue, forever.
   */
  tick(now = Date.now()): void {
    for (const [c, d] of this.driven) {
      if (d.replying && !c.busy && !c.waitingForAnswer && now - d.sentAt > SETTLE_MS) void this.ended(c);
      if (d.until < now) d.over();
    }
  }

  private async ended(c: Conversation): Promise<void> {
    const d = this.driven.get(c);
    if (!d) return;
    if (d.replying && !c.busy) {
      d.replying = false;
      const said = d.said.trim() || 'It finished without saying anything.';
      const ids = d.ids.splice(0);
      await this.answer(d.from, ids, `[${this.host.project || 'no folder'} · ${d.title}]\n\n${cut(said)}`, undefined, c);
    }
    if (c.busy || c.waitingForAnswer || d.replying) return;
    const next = d.queue.shift();
    if (next) await this.send(c, d, next.id, next.text);
  }

  /**
   * Posts an answer, and only then ends the messages it is for. If this window can't post, as a VS Code that isn't
   * connected to the messenger, one that can does it.
   */
  private async answer(from: From, ids: string[], text: string, picture?: string, by?: Conversation): Promise<void> {
    let tell: Omit<Tell, 'id' | 'at'> | undefined;
    try {
      await postWith(await this.host.messenger(from.on), from.channel, commandsFor(from.on, text), picture);
      if (picture) fs.rmSync(picture, { force: true });
    } catch (err) {
      this.host.problem(`The remote chat in ${MESSENGERS[from.on]}: ${errMessage(err)}`);
      tell = { text, ...(picture && { picture }) };
    }
    const chat = by && this.host.chats().find((x) => x.opened === by);
    endLetters(this.host.ledger, ids, tell, chat && this.listed(chat));
  }

  /** The window closes. What it took and didn't answer stays in the ledger, where another window finds it. */
  dispose(): void {
    this.closing = true;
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

function openedText(o: NonNullable<ReturnType<typeof openedChat>>): string {
  const went = o.sent ? `Your message${o.sent === 1 ? ' went' : 's went'} there. ` : '';
  if (o.isPicked) return went.trim() || 'Write what you want it to do.';
  return `${went}${o.isBehindAssistant ? 'You talk to an assistant now, and /with off goes to the new chat.' : 'You picked something else meanwhile, so /sessions has it.'}`;
}

function cut(text: string): string {
  return text.length > MAX_REPLY ? `${text.slice(0, MAX_REPLY)}…\n\nThe rest is in VS Code.` : text;
}
