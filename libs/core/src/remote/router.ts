import * as fs from 'node:fs';
import { MaybePosted, taggedBy, type Message, type Messenger } from '@antiphon/shared/messengers/api';
import { asksIn, REMOTE_VERSION, type LiveChat, type LiveSchedule, type LiveWindow } from '../live/registry';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import { isProjectName } from '../projects';
import { commandsFor, HELP, numberIn, parseCommand, type Command } from './commands';
import { empty, isOpening, loose, type From, type Kept, type Ledger, type LedgerFile, type Letter, type Listed, type ListedAssistant } from './ledger';

/** Messages from before the remote chat was read the first time are not news. */
const FIRST_LOOK_MS = 60_000;
/** So many message ids are remembered as handled, in case a cursor is lost. */
const MAX_DONE = 200;
/** A message waits this long for a pick. Later nobody remembers what it was about. */
const KEEP_MS = 60 * 60_000;
/** While messages are kept, the user is asked again only after this long. */
const ASK_AGAIN_MS = 10 * 60_000;
/** A list that was shown longer ago is out of sight, so a number alone is no pick from it. */
const CHOOSING_MS = 60 * 60_000;
/** So often in a row a window must be missing before it counts as closed, about 15 seconds: a reload takes a few, and after the Mac slept not all windows say at once that they are there. */
const MISSING_LOOKS = 5;
/** The only chat there is gets a message without a word only after it was the only one for so long: after a restart the other windows are not there at once. */
const ALONE_MS = 15_000;
/** A window that is there but took nothing for so long hangs. */
const STUCK_MS = 10 * 60_000;
/** A notice that can't be posted has no use after a day. */
const TELL_MS = 24 * 60 * 60_000;
/** One that may have been posted is tried only so often, or it could come again and again. */
const MAX_MAYBE = 3;
/** The first line of a run's message: "[antiphon · /fix-bug: Fix the login · 1a2b3c4d]". */
const RUN_LABEL = /^\[[^\]\n]* · ([0-9a-f]{8})\]/i;

export interface RouterHost {
  /** The remote chat, if the user chose one. */
  place(): AskPlace | undefined;
  /** When the user chose it, in ms: nothing from before counts, also if they had used the same chat once. */
  since?(): number | undefined;
  /** The messages that a version before this one has handled there. */
  doneBefore?(place: AskPlace): string[];
  messenger(place: AskPlace): Promise<Pick<Messenger, 'read' | 'post' | 'postPicture'>>;
  windows(): LiveWindow[];
  /** Such as "MacBook Pro", at the top of lists, as two Macs may share a group. */
  mac: string;
  /** The Telegram bot's name, so that "/sessions@otherbot" is left to that one. */
  bot?(): Promise<string | undefined>;
  /** Whether this window still holds the router's lease, checked before each message. */
  stillOwner?(): boolean;
  now?(): number;
  /** What the workflows do now, in words, and as a picture if one can be made. */
  status(windows: LiveWindow[]): Promise<{ text: string; picture?: string }>;
  problem(text: string): void;
}

/** Where messages go now. */
type Target =
  | { window: LiveWindow; letter: (k: Kept, from: From) => Letter; chat?: LiveChat; pick?: Listed }
  /** `away`: its window is gone for a moment, as in a reload. */
  | 'away'
  | 'gone';

/**
 * Reads the remote chat for all windows on the Mac: one window at a time does this, the one that holds its lease. It
 * answers the commands from the live registry, and hands every other message to the window that has the chat that
 * was picked, which types it into that chat and posts the answer itself. Only the chosen person's messages count.
 *
 * It never guesses between several chats: it keeps the message and asks. Each step is one change of the ledger, from
 * which any window can go on.
 */
export class RemoteRouter {
  private busy = false;
  /** How often in a row a window was missing. */
  private readonly missing = new Map<string, number>();
  /** The windows and chats of the last look, and since when they are the same. */
  private same = { what: '', since: 0 };

  constructor(
    private readonly file: LedgerFile,
    private readonly host: RouterHost,
    private readonly aloneMs = ALONE_MS,
  ) {}

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.pass();
    } catch (err) {
      this.host.problem(`The remote chat: ${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  private async pass(): Promise<void> {
    const place = this.host.place();
    if (!place) return;
    const since = this.host.since?.();
    const key = [place.on, place.channel, place.person, since].filter(Boolean).join(':');
    // Another chat was chosen, or the same one anew: nothing from before counts there.
    if (this.file.read().place !== key) {
      const start = Math.max(this.now() - FIRST_LOOK_MS, since ?? 0);
      this.file.change((l) => (l.place === key ? undefined : { ...empty(), place: key, done: this.host.doneBefore?.(place) ?? [], from: new Date(start).toISOString() }));
    }
    const from: From = { on: place.on, channel: place.channel, person: place.person };
    const api = await this.host.messenger(place);
    this.look();
    this.file.change((l) => this.settle(l, from));
    await this.tell(api, place);
    const { cursor: read, from: start } = this.file.read();
    // Replies too: in the remote chat, a reply to one of the bot's answers is for the chat, unless it answers a question.
    const { messages, cursor } = await api.read(place.channel, { from: start!, cursor: read, word: '', replies: true });
    const bot = await this.host.bot?.().catch(() => undefined);
    for (const m of messages) {
      // Another window may have taken over meanwhile, as a slow messenger can outlast a heartbeat: it handles the rest.
      if (!this.isOwner()) return;
      this.file.change((l) => {
        if (l.place !== key || l.done.includes(m.id)) return undefined;
        const next = this.handle(m, { ...l, done: [...l.done, m.id].slice(-MAX_DONE) }, place, from, bot);
        return this.settle(next, from) ?? next;
      });
      await this.tell(api, place);
    }
    if (this.isOwner() && cursor && cursor !== read) this.file.change((l) => (l.place === key ? { ...l, cursor } : undefined));
  }

  private isOwner = (): boolean => !this.host.stillOwner || this.host.stillOwner();

  /** Counts for how long each window that matters is missing. */
  private look(): void {
    const windows = this.windows();
    const what = windows.flatMap((w) => [w.id, ...w.chats.map((c) => c.id)]).join(' ');
    if (what !== this.same.what || !this.same.since) this.same = { what, since: this.now() };
    const there = new Set(windows.map((w) => w.id));
    const l = this.file.read();
    const wanted = new Set([...l.letters.map((s) => s.window), ...(l.pick && !isOpening(l.pick) ? [l.pick.window] : []), ...(l.with ? [l.with.window] : [])]);
    for (const id of this.missing.keys()) if (!wanted.has(id)) this.missing.delete(id);
    for (const id of wanted) this.missing.set(id, there.has(id) ? 0 : (this.missing.get(id) ?? 0) + 1);
  }

  /** Those that can take messages: one that was not reloaded after an update looks for them in another place. */
  private windows(): LiveWindow[] {
    return this.host.windows().filter((w) => (w.remote ?? 1) >= REMOTE_VERSION);
  }

  /** For the lists, or the user would wonder where a chat is. */
  private oldOnes(): string {
    const n = this.host.windows().length - this.windows().length;
    return n
      ? `\n\n${n === 1 ? 'A VS Code window still runs' : `${n} VS Code windows still run`} an older Antiphon, so ${n === 1 ? 'its' : 'their'} chats are not here. Reload ${n === 1 ? 'it' : 'them'} on the Mac.`
      : '';
  }

  private isGone(window: string): boolean {
    return (this.missing.get(window) ?? 0) >= MISSING_LOOKS;
  }

  /** Posts what the user still has to hear. Crossed off only then, so nothing is lost if this window closes in between. */
  private async tell(api: Pick<Messenger, 'post' | 'postPicture'>, place: AskPlace): Promise<void> {
    for (const t of this.file.read().tells) {
      if (!this.isOwner()) return;
      const cross = () => this.file.change((l) => ({ ...l, tells: l.tells.filter((x) => x.id !== t.id) }));
      try {
        const { text, picture } = t.status ? await this.host.status(this.host.windows()) : t;
        await postWith(api, place.channel, commandsFor(place.on, text), picture);
        cross();
        if (picture) fs.rmSync(picture, { force: true });
      } catch (err) {
        this.host.problem(`The remote chat: ${(err as Error).message}`);
        const tried = (t.tried ?? 0) + (err instanceof MaybePosted ? 1 : 0);
        if (tried >= MAX_MAYBE || this.now() - t.at > TELL_MS) cross();
        else if (tried !== t.tried) this.file.change((l) => ({ ...l, tells: l.tells.map((x) => (x.id === t.id ? { ...x, tried } : x)) }));
        return; // the others would fail as well, and would then come before this one
      }
    }
  }

  /** What follows from the windows that are there now: letters that can't arrive, and messages that wait for a pick. */
  private settle(l: Ledger, from: From): Ledger | undefined {
    const now = this.now();
    let next = this.learn(l);
    for (const s of l.letters) {
      const isStuck = s.state === 'sent' && now - s.at > STUCK_MS;
      if (!this.isGone(s.window) && !isStuck) continue;
      next = { ...next, letters: next.letters.filter((x) => x.id !== s.id) };
      const text = lostText(s.letter, s.state === 'taken', isStuck);
      const isOpener = isOpening(next.pick) && next.pick.opening === s.id;
      if (isOpener) next = { ...next, pick: undefined, ask: true };
      // Behind an assistant they are not for that one either, see `unopened`.
      const isAsked = isOpener && !next.with;
      if (isAsked) next = free(next, s.id);
      next = isAsked && loose(next).length ? this.askWho(next, s.id, `${text} Who is this for?`) : this.say(next, s.id, text, now);
    }
    next = this.unopened(next, now);
    const waiting = loose(next);
    if (waiting.length) {
      if (!next.pick && !next.with && !next.ask) next = this.firstPick(next, from);
      const target = this.target(next);
      if (!target && next.ask && loose(next).length && !next.askedAt) next = this.askWho(next, waiting.at(-1)!.id);
      else if (target === 'gone') next = this.lostPick(next, waiting.at(-1)!.id);
      else if (target && target !== 'away') next = this.sendKept(next, target, from);
    }
    const old = next.kept.filter((k) => now - k.at > KEEP_MS);
    if (old.length)
      next = this.say(
        { ...next, kept: next.kept.filter((k) => !old.includes(k)) },
        old[0].id,
        `Nobody was picked for an hour, so I dropped ${old.length === 1 ? quoted(old[0].text) : `${old.length} messages`}. Write again when you like.`,
        now,
      );
    return next === l ? undefined : next;
  }

  /**
   * Messages for a chat that could not be opened. Those for the pick wait for another one. If the user went on to
   * something else, they are told: what they wrote for one project must not go to another.
   */
  private unopened(l: Ledger, now: number): Ledger {
    const opening = new Set(l.letters.map((s) => s.id));
    const lost = l.kept.filter((k) => k.opening && !opening.has(k.opening));
    if (!lost.length) return l;
    if (!l.pick && !l.with) return { ...l, kept: l.kept.map((k) => (lost.includes(k) ? { ...k, opening: undefined } : k)) };
    const text = `${lost.map((k) => quoted(k.text)).join(', ')} didn’t arrive: the chat ${lost.length === 1 ? 'it was' : 'they were'} for could not be opened. Write it again where you want it.`;
    return this.say({ ...l, kept: l.kept.filter((k) => !lost.includes(k)) }, lost[0].id, text, now);
  }

  /** What is new about the picked chat, above all its lasting id, by which it is found again after a reload. */
  private learn(l: Ledger): Ledger {
    const { pick } = l;
    if (!pick || isOpening(pick)) return l;
    const w = this.windows().find((x) => x.id === pick.window);
    const chat = w?.chats.find((c) => c.id === pick.chat);
    if (!w || !chat) return l;
    const now = listed(w, chat);
    return JSON.stringify(now) === JSON.stringify(pick) ? l : { ...l, pick: now };
  }

  /** Nothing was ever picked. The only chat there is gets the message, otherwise the user is asked. Unchanged while it isn't sure that it is the only one. */
  private firstPick(l: Ledger, from: From): Ledger {
    const windows = this.windows();
    if (this.host.windows().length !== 1 || windows.length !== 1 || windows[0].chats.length > 1) return { ...l, ask: true };
    if (this.now() - this.same.since < this.aloneMs) return l;
    const [w] = windows;
    return w.chats.length ? { ...l, pick: listed(w, w.chats[0]) } : this.open(`${loose(l)[0].id}-new`, l, w, from);
  }

  /** The only chat there is, once it is sure that no other window is still opening. */
  private onlyChat(): Listed | undefined {
    const [w, ...more] = this.host.windows();
    if (!w || more.length || w.chats.length !== 1 || !this.windows().length || this.now() - this.same.since < this.aloneMs) return undefined;
    return listed(w, w.chats[0]);
  }

  /** The assistant or chat that messages go to. Undefined if nothing is picked. */
  private target(l: Ledger): Target | undefined {
    const windows = this.windows();
    if (l.with) {
      const { name, folder, window } = l.with;
      const has = (w: LiveWindow) => w.assistants.includes(name);
      const w = windows.find((x) => x.id === window && has(x)) ?? (windows.some((x) => x.id === window) || this.isGone(window) ? windows.find((x) => x.folder === folder && has(x)) : undefined);
      if (w) return { window: w, letter: ({ text, author }, from) => ({ kind: 'ask', assistant: name, text, from, author }) };
      return windows.some((x) => x.id === window) || this.isGone(window) ? 'gone' : 'away';
    }
    if (!l.pick) return undefined;
    if (isOpening(l.pick)) return 'away';
    const { pick } = l;
    const to = (window: LiveWindow, chat: LiveChat): Target => ({
      window,
      chat,
      pick: listed(window, chat),
      letter: ({ text, spoken }, from) => ({ kind: 'say', chat: chat.id, text, from, ...(spoken && { spoken }) }),
    });
    const own = windows.find((w) => w.id === pick.window);
    const same = own?.chats.find((c) => c.id === pick.chat);
    if (same) return to(own!, same);
    // The same conversation in another window, or again in this one.
    for (const w of windows) for (const c of w.chats) if (pick.session && c.session === pick.session) return to(w, c);
    if (own) return 'gone';
    if (!this.isGone(pick.window)) return 'away';
    // Its window was reloaded, or the project is open in another one: the conversation goes on there.
    const w = pick.session && pick.agent && pick.folder ? lastUsed(windows.filter((x) => x.folder === pick.folder)) : undefined;
    if (!w) return 'gone';
    const reopen = { agent: pick.agent!, session: pick.session!, ...(pick.cwd && { cwd: pick.cwd }), title: pick.title };
    return { window: w, letter: ({ text, spoken }, from) => ({ kind: 'say', chat: '', text, from, reopen, ...(spoken && { spoken }) }) };
  }

  private sendKept(l: Ledger, target: Exclude<Target, string>, from: From): Ledger {
    const letters = loose(l).map((k) => ({ id: k.id, window: target.window.id, letter: target.letter(k, from), state: 'sent' as const, at: this.now() }));
    return { ...l, kept: l.kept.filter((k) => k.opening), askedAt: undefined, letters: [...l.letters, ...letters], ...(target.pick && { pick: target.pick }) };
  }

  /** The picked chat or assistant is closed. Never another one by itself: the message could be about another project. */
  private lostPick(l: Ledger, id: string): Ledger {
    const name = l.with ? l.with.name : l.pick && !isOpening(l.pick) ? `“${l.pick.title}”` : 'The chat';
    return this.askWho({ ...l, pick: undefined, with: undefined, ask: true }, id, `${name} is closed. Who is this for?`);
  }

  private askWho(l: Ledger, id: string, first?: string): Ledger {
    const windows = this.windows();
    const chats = listOf(windows).length;
    const count = (n: number, what: string) => `${n} ${what}${n === 1 ? ' is' : 's are'} open`;
    const start = first ?? `${chats ? count(chats, 'chat') : count(windows.length, 'window')}. Who is this for?`;
    const lines = [chats ? '/sessions: pick a chat' : '/newcode and a name: open a project', windows.some((w) => w.assistants.length) && '/assistants: pick an assistant'].filter(Boolean);
    return this.say({ ...l, ask: true, askedAt: this.now() }, id, `${start}\n${lines.join('\n')}\n\nI’ll pass your message on once you pick.${this.oldOnes()}`);
  }

  private say(l: Ledger, id: string, text: string, at = this.now()): Ledger {
    return { ...l, tells: [...l.tells, { id: `${id}-${l.tells.length}-${l.n}`, at, text }] };
  }

  /**
   * Only the chosen person, in writing or in a voice message that was understood, and only a message whose author is
   * known. Not an answer to a run, by its id or as a reply to its question, which the window that asked takes. A reply
   * to a run's message that waits for nothing, as an answered question or an old notice, is `over`: it is no message
   * for the chat either. So is a reply to another part of a long question, whose first part has the run's label.
   */
  private whose(m: Message, place: AskPlace): 'chat' | 'run' | 'over' | 'not theirs' {
    if (m.app || !m.text.trim() || m.authorId !== place.person) return 'not theirs';
    const asks = this.host.windows().flatMap((w) => w.asks.filter((a) => a.on === place.on && a.channel === place.channel));
    if (m.replyTo && asks.some((a) => a.ts === m.replyTo)) return 'run';
    if (asks.some((a) => a.tag && taggedBy(m.text, a.tag))) return 'run';
    const label = m.replyTo && RUN_LABEL.exec(m.replyToLine ?? '');
    if (label) return asks.some((a) => a.tag && label[1].toLowerCase() === a.tag.toLowerCase()) ? 'run' : 'over';
    return 'chat';
  }

  private handle(m: Message, l: Ledger, place: AskPlace, from: From, bot: string | undefined): Ledger {
    const whose = this.whose(m, place);
    if (whose === 'over') return this.say(l, m.id, 'That question is not waiting any more, so it did not go into the chat. /waiting lists what waits now.');
    if (whose !== 'chat') return l;
    // A voice message can hear the wrong word, so only writing is a command.
    const parsed = m.spoken ? undefined : parseCommand(m.text, bot);
    // A pick on the other Mac's bot: this Mac drops its own, so that only one Mac acts on what comes next.
    if (parsed && 'other' in parsed) return /^\s*\/use@/i.test(m.text) ? { ...l, pick: undefined, with: undefined, ask: true } : l;
    const windows = this.windows();
    if (parsed) {
      const done = this.command(m.id, parsed.command, parsed.slashed, l, windows, from);
      if (done) return this.stillAsks(m.id, l, done, from);
    }
    const n = m.spoken ? undefined : numberIn(m.text);
    if (n !== undefined) {
      const isShown = l.choosing && this.now() - l.choosing.at < CHOOSING_MS;
      if (isShown) return this.stillAsks(m.id, l, l.choosing!.what === 'chats' ? this.pickChat(m.id, n, l, windows) : this.pickAssistant(m.id, n, l, windows), from);
      // It answers "Who is this for?" without the list.
      if (!l.pick && !l.with && loose(l).length) return this.showChats(m.id, l, windows);
    }
    return this.message(m, l, from);
  }

  /**
   * The chat that was picked asked something, and a plain message would have answered it. That goes somewhere else now,
   * so the user has to know how to answer it still.
   */
  private stillAsks(id: string, before: Ledger, l: Ledger, from: From): Ledger {
    const chatOf = (x: Ledger) => (x.pick && !isOpening(x.pick) && !x.with ? x.pick : undefined);
    const [was, is] = [chatOf(before), chatOf(l)];
    if (!was || (is && is.window === was.window && is.chat === was.chat)) return l;
    const ask = asksIn(this.windows(), from.on, from.channel).find((a) => a.window === was.window && a.chat === was.chat);
    return ask ? this.say(l, id, `${ask.label} still waits for an answer. Reply to its question to give it.`) : l;
  }

  /** Something for a chat or an assistant. */
  private message(m: Message, l: Ledger, from: From): Ledger {
    const opening = !l.with && isOpening(l.pick) && l.pick.opening;
    const kept: Kept[] = [...l.kept, { id: m.id, text: m.text, author: m.author, at: this.now(), ...(m.spoken && { spoken: true }), ...(opening && { opening }) }];
    let next: Ledger = { ...l, kept, choosing: undefined };
    if (!l.pick && !l.with && !l.ask) {
      next = this.firstPick(next, from);
      if (isOpening(next.pick) || (!next.pick && !next.ask)) return next; // it goes on in settle
    }
    const target = this.target(next);
    if (!target) return loose(l).length && this.now() - (l.askedAt ?? 0) < ASK_AGAIN_MS ? { ...next, choosing: l.choosing } : this.askWho(next, m.id);
    if (target === 'gone') return this.lostPick(next, m.id);
    if (target === 'away') return next; // it goes there once the chat is back, see settle
    const sent = this.sendKept(next, target, from);
    const { chat, window } = target;
    return chat?.busy && !chat.waiting ? this.say(sent, m.id, `[${nameOf(window)} · ${chat.title}] is busy. Your message goes in when it has finished.`) : sent;
  }

  /**
   * What is written meanwhile waits for the new chat, and doesn't go to the one from before, nor to one that is opened
   * after it. `name`: the user asked for this chat, so they are told that what waited for a pick goes there.
   */
  private open(id: string, l: Ledger, w: LiveWindow, from: From, letter: Letter = { kind: 'new', from }, name?: string): Ledger {
    const waiting = loose(l).length;
    const told = name && waiting ? this.say(l, id, `Your message${waiting === 1 ? ' goes' : 's go'} to ${name} once it is open.`) : l;
    return {
      ...told,
      kept: l.kept.map((k) => (k.opening ? k : { ...k, opening: id })),
      pick: { opening: id },
      with: undefined,
      ask: undefined,
      choosing: undefined,
      letters: [...l.letters, { id, window: w.id, letter, state: 'sent', at: this.now() }],
    };
  }

  /** Undefined if it isn't one after all, so that it goes on as a message. */
  private command(id: string, c: Command, slashed: boolean, l: Ledger, windows: LiveWindow[], from: From): Ledger | undefined {
    const send = (window: string, letter: Letter): Ledger => ({ ...l, letters: [...l.letters, { id, window, letter, state: 'sent', at: this.now() }] });
    switch (c.kind) {
      case 'help':
        return this.say(l, id, HELP);
      case 'sessions':
        return this.showChats(id, l, windows);
      case 'use':
        return this.pickChat(id, c.n, l.list.length ? l : { ...l, list: listOf(windows) }, windows);
      case 'unuse':
        return this.say({ ...l, pick: undefined, with: undefined, ask: true, choosing: undefined }, id, 'No chat is picked now. /sessions lists them.');
      case 'newchat': {
        if (c.named)
          return this.say(
            l,
            id,
            '/newchat takes no name: it opens a chat in the project you talk to. For another project, pick one of its chats with /sessions first. /newcode shop makes or opens a project.',
          );
        if (isOpening(l.pick))
          return this.say(l, id, `A new chat is being opened already. ${l.with ? `You talk to ${l.with.name} now, and /with off goes to the chat.` : 'What you write next goes there.'}`);
        const at = this.target({ ...l, with: undefined, pick: l.pick ?? this.onlyChat() });
        if (at === 'away') return this.say(l, id, 'The window of your chat is just being reloaded. Write /newchat again in a moment.');
        if (at && at !== 'gone') return this.open(id, l, at.window, from, { kind: 'new', from, asked: true }, 'the new chat');
        // The other project of a chat that nobody picked would be a guess.
        return this.showChats(id, this.say(l, id, '/newchat opens a chat in the project you talk to, and you are in no chat now. Pick one first, then write /newchat again.'), windows);
      }
      case 'new':
        // Without the slash it is only that if it names a project, as it did before.
        if (!slashed && !windows.some((w) => w.project.toLowerCase() === c.project.toLowerCase())) return undefined;
        return this.say(l, id, '/new is called /newchat now, without a name: it opens a chat in the project you talk to. /newcode shop makes or opens a project.');
      case 'newcode': {
        // What is written next is not for the chat from before, which the user wanted to leave.
        const left = { ...l, pick: undefined, with: undefined, ask: true };
        const none = l.pick || l.with ? ' No chat is picked now, so what you write next doesn’t go to the one from before.' : '';
        if (!isProjectName(c.project))
          return this.say(
            left,
            id,
            `${c.project ? `${quoted(c.project)} can’t be the name of a project` : 'The project needs a name'}. It begins with a letter or a digit, and has only letters, digits, dots, dashes and underscores, no spaces, such as /newcode my-shop.${none}`,
          );
        // Written twice, it is one wish. The first one goes on, also if another chat was picked meanwhile.
        const same = l.letters.find(({ letter }) => letter.kind === 'newcode' && letter.project.toLowerCase() === c.project.toLowerCase());
        if (same)
          return this.say(
            { ...left, pick: { opening: same.id }, ask: undefined, kept: l.kept.map((k) => (k.opening ? k : { ...k, opening: same.id })) },
            id,
            `${c.project} is being opened already. What you write next goes there.${goThere(l)}`,
          );
        // Exactly one window does it, in the app that the user was in last.
        const w = lastUsed(windows.filter((x) => x.opens));
        if (!w) return this.say(left, id, 'No VS Code window can do that yet. Reload them on the Mac, so that they run the new Antiphon.' + none);
        return this.open(id, l, w, from, { kind: 'newcode', project: c.project, from }, c.project);
      }
      case 'waiting': {
        const asks = asksIn(this.host.windows(), from.on, from.channel);
        return this.say(
          l,
          id,
          asks.length
            ? `${this.host.mac}: ${asks.length} waiting for you\n${asks.map((a) => `- ${a.label}`).join('\n')}\n\nReply to the question, or write its id and your answer, such as “${asks[0].tag?.slice(0, 4) ?? '1a2b'} yes”.`
            : 'Nothing waits for you here.',
        );
      }
      case 'assistants': {
        const assistants = assistantsOf(windows);
        if (!assistants.length) return this.say(l, id, 'The open projects have no assistants.');
        const several = new Set(assistants.map((a) => a.folder)).size > 1;
        const lines = assistants.map((a, i) => `${i + 1}. ${a.name}${several ? ` (${a.project || 'no folder'})` : ''}`);
        return this.say(
          { ...l, assistants, choosing: { what: 'assistants', at: this.now() } },
          id,
          `Assistants\n${lines.join('\n')}\n\nReply with a number to talk to one. /with off goes back to the chat.`,
        );
      }
      case 'ask':
      case 'with': {
        const found = this.assistant(c.name, l, windows);
        if (typeof found === 'string') {
          if (!slashed) return undefined;
          return this.say(l, id, found);
        }
        const { window, name } = found;
        if (c.kind === 'with') return this.talkTo(id, l, found);
        return send(window, { kind: 'ask', assistant: name, text: c.text, from, author: 'you' });
      }
      case 'without': {
        const { pick } = l;
        const back = { ...l, with: undefined, choosing: undefined };
        if (!l.with) return this.say(back, id, 'Not talking to an assistant now.');
        return this.say(back, id, pick && !isOpening(pick) ? `Back to [${pick.project || 'no folder'} · ${pick.title}].` : 'No longer talking to an assistant.');
      }
      case 'resume': {
        const holders = windows.filter((w) => w.runs.some((r) => r.id.startsWith(c.run)));
        const ids = new Set(holders.flatMap((w) => w.runs.filter((r) => r.id.startsWith(c.run)).map((r) => r.id)));
        if (ids.size !== 1) return this.say(l, id, ids.size ? `“${c.run}” is the start of more than one run. Write more of its id.` : `No open window knows a run that starts with ${c.run}.`);
        return send(holders[0].id, { kind: 'resume', run: [...ids][0], ...(c.with && { with: c.with }), from });
      }
      case 'schedules': {
        const wrong = [...new Set(windows.flatMap((w) => (w.schedulesWrong ? [`${nameOf(w)}: ${w.schedulesWrong}`] : [])))];
        const lines = windows.flatMap((w) =>
          w.schedules.filter((s) => isFirst(windows, w, s)).map((s) => `- ${nameOf(w)}: ${s.name}, ${s.next ? `next ${new Date(s.next).toLocaleString()}` : 'not again'}`),
        );
        return this.say(
          l,
          id,
          [
            ...wrong,
            ...(lines.length ? [`Schedules:\n${lines.join('\n')}\n\n/run name starts one now.`] : []),
            ...(lines.length || wrong.length ? [] : ['There are no schedules, or the scheduler is off. Turn it on under Preferences on the Mac.']),
          ].join('\n\n'),
        );
      }
      case 'run': {
        const isIt = (s: { name: string }) => s.name.toLowerCase() === c.name.toLowerCase();
        const holders = windows.filter((w) => w.schedules.some(isIt));
        // VS Code and another app with one project share its schedules, so either can start it.
        const ids = new Set(holders.flatMap((w) => w.schedules.filter(isIt).map((s) => s.id)));
        if (ids.size === 1) return send(lastUsed(holders)!.id, { kind: 'schedule', schedule: [...ids][0], from });
        if (!slashed) return undefined;
        return this.say(l, id, holders.length ? `More than one project has a schedule named ${c.name}.` : `There is no schedule named ${c.name}. /schedules lists them.`);
      }
      case 'status': {
        const told = this.say(l, id, '');
        return { ...told, tells: told.tells.map((t, i) => (i === told.tells.length - 1 ? { ...t, status: true } : t)) };
      }
      case 'screenshot': {
        const named = c.project && windows.filter((x) => x.project.toLowerCase() === c.project!.toLowerCase());
        if (named && !named.length) {
          if (!slashed) return undefined;
          return this.say(l, id, `No window has the project ${c.project} open. These do: ${[...new Set(windows.map((x) => x.project).filter(Boolean))].join(', ') || 'none'}.`);
        }
        const picked = l.with?.window ?? (l.pick && !isOpening(l.pick) ? l.pick.window : undefined);
        const w = named ? lastUsed(named) : (windows.find((x) => x.id === picked) ?? lastUsed(windows));
        return w ? send(w.id, { kind: 'screenshot', from }) : l;
      }
    }
  }

  private showChats(id: string, l: Ledger, windows: LiveWindow[]): Ledger {
    const list = listOf(windows);
    const text = this.sessions(windows, list);
    if (!list.length) return this.say({ ...l, list }, id, text);
    return this.say({ ...l, list, choosing: { what: 'chats', at: this.now() } }, id, `${text}\n\nReply with a number to pick one.`);
  }

  private pickChat(id: string, n: number, l: Ledger, windows: LiveWindow[]): Ledger {
    const found = l.list[n - 1];
    const w = found && windows.find((x) => x.id === found.window);
    const chat = w?.chats.find((x) => x.id === found.chat);
    // What is written next is not for the chat from before: the user just wanted another one.
    if (!w || !chat) return this.showChats(id, this.say({ ...l, pick: undefined, with: undefined, ask: true }, id, `There is no chat ${n} now.`), windows);
    const text = `Now talking to [${nameOf(w)} · ${chat.title}].${goThere(l)}`;
    return this.say({ ...l, pick: listed(w, chat), with: undefined, ask: undefined, choosing: undefined }, id, text);
  }

  private pickAssistant(id: string, n: number, l: Ledger, windows: LiveWindow[]): Ledger {
    const found = l.assistants[n - 1];
    const now = found && assistantsOf(windows).find((a) => a.name === found.name && a.folder === found.folder);
    if (now) return this.talkTo(id, l, now);
    return this.say({ ...l, pick: undefined, with: undefined, ask: true }, id, `There is no assistant ${n} now. /assistants lists them.`);
  }

  private talkTo(id: string, l: Ledger, a: ListedAssistant): Ledger {
    const text = `Now talking to ${a.name} of ${a.project || 'no folder'}.${goThere(l)} /with off stops that.`;
    return this.say({ ...l, with: a, choosing: undefined }, id, text);
  }

  /** The assistant of this name: of the picked chat's project, if several have one. */
  private assistant(name: string, l: Ledger, windows: LiveWindow[]): ListedAssistant | string {
    const found = assistantsOf(windows).filter((a) => a.name.toLowerCase() === name.toLowerCase());
    if (!found.length) return `No open project has an assistant named ${name}. /assistants lists them.`;
    const folder = l.pick && !isOpening(l.pick) ? l.pick.folder : undefined;
    const one = found.length === 1 ? found[0] : found.find((a) => a.folder === folder);
    return one ?? `${name} is in more than one project: ${found.map((a) => a.project).join(', ')}. /assistants lists them, with a number to pick one.`;
  }

  /** The numbered list of open chats, headed by the Mac's name. */
  private sessions(windows: LiveWindow[], list: Listed[]): string {
    if (!list.length) return `${this.host.mac}: no chats are open. /newcode and a name opens a project.${this.oldOnes()}`;
    const lines = list.map((x, i) => {
      const w = windows.find((y) => y.id === x.window)!;
      const c = w.chats.find((y) => y.id === x.chat)!;
      const app = windows.some((y) => y.app !== w.app) ? ` (${w.app.replace(/^Visual Studio Code\s*-?\s*/, '') || 'VS Code'})` : '';
      return `${i + 1}. ${nameOf(w)}${app} · ${c.title} · ${c.agent}${c.model ? `, ${c.model}` : ''} · ${c.waiting ? 'waits for you' : c.busy ? 'busy' : 'idle'}`;
    });
    return `${this.host.mac}: ${list.length} open chat${list.length === 1 ? '' : 's'}\n${lines.join('\n')}${this.oldOnes()}`;
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }
}

/** What waited for a pick. What was written for a chat that is being opened still goes to that one. */
function goThere(l: Ledger): string {
  const n = loose(l).length;
  return n ? ` Your message${n === 1 ? ' goes' : 's go'} there.` : '';
}

/** What waited for this chat waits for a pick again. */
const free = (l: Ledger, opening: string): Ledger => ({ ...l, kept: l.kept.map((k) => (k.opening === opening ? { ...k, opening: undefined } : k)) });

const nameOf = (w: LiveWindow): string => w.project || 'no folder';

const listed = (w: LiveWindow, c: LiveChat): Listed => ({
  window: w.id,
  chat: c.id,
  title: c.title,
  project: w.project,
  folder: w.folder,
  ...(c.session && { session: c.session }),
  ...(c.agentId && { agent: c.agentId }),
  ...(c.cwd && { cwd: c.cwd }),
});

/** All chats of all windows, in a stable order. */
export function listOf(windows: LiveWindow[]): Listed[] {
  return windows.flatMap((w) => w.chats.map((c) => listed(w, c)));
}

/** Two windows of the same project have the same assistants. */
function assistantsOf(windows: LiveWindow[]): ListedAssistant[] {
  const all = windows.flatMap((w) => w.assistants.map((name) => ({ window: w.id, name, project: w.project, folder: w.folder })));
  return all.filter((a, i) => all.findIndex((b) => b.name === a.name && b.folder === a.folder) === i);
}

/** Two apps with one project share its schedules. They are listed once. */
const isFirst = (windows: LiveWindow[], w: LiveWindow, s: LiveSchedule): boolean => windows.find((x) => x.schedules.some((y) => y.id === s.id)) === w;

/** Of several windows with one project, the one the user was in last. */
const lastUsed = (windows: LiveWindow[]): LiveWindow | undefined => windows.reduce<LiveWindow | undefined>((a, b) => (a && (a.used ?? 0) >= (b.used ?? 0) ? a : b), undefined);

/** Enough of a message to know which one is meant. */
export function quoted(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return `“${line.length > 60 ? `${line.slice(0, 60)}…` : line}”`;
}

function lostText(letter: Letter, taken: boolean, stuck: boolean): string {
  const why = stuck ? 'its window doesn’t respond' : 'its window was closed or reloaded';
  switch (letter.kind) {
    case 'say':
    case 'ask':
      return taken
        ? `The window of that chat was closed or reloaded before I could post an answer to ${quoted(letter.text)}. Look at what is done before you write it again.`
        : `${quoted(letter.text)} didn’t arrive: ${why}. Write it again.`;
    case 'new':
      return `No new chat was opened: ${why}.`;
    case 'newcode':
      // The folder may be there and its window too. To ask again does no harm, as it then only opens a chat there.
      return taken ? `I don’t know if ${letter.project} was opened: ${why} meanwhile. Write /newcode ${letter.project} again.` : `${letter.project} was not opened: ${why}. Write it again.`;
    case 'screenshot':
      return `There is no screenshot: ${why}.`;
    default:
      return taken ? `The window ${stuck ? 'stopped answering' : 'was closed or reloaded'} while it did that. Look at Runs before you try it again.` : `That didn’t arrive: ${why}. Write it again.`;
  }
}

/** The words go below the picture. Without one, or if it can't be sent, they go alone. */
export async function postWith(api: Pick<Messenger, 'post' | 'postPicture'>, channel: string, text: string, picture?: string): Promise<void> {
  if (picture) {
    try {
      return await api.postPicture(channel, picture, text);
    } catch (err) {
      if (err instanceof MaybePosted) throw err;
      text = `${text}\n\n(The picture could not be sent: ${(err as Error).message})`;
    }
  }
  await api.post(channel, text);
}
