import * as path from 'node:path';
import { taggedBy, type Message, type Messenger } from '../messengers/api';
import { readJson, writeJson } from '../live/files';
import type { From, Letter } from '../live/mail';
import { asksIn, type LiveWindow } from '../live/registry';
import type { AskPlace } from '../workflows/api';
import { HELP, parseCommand, type Command } from './commands';

/** Messages from before the remote chat was read the first time are not news. */
const FIRST_LOOK_MS = 60_000;
/** So many message ids are remembered as handled, in case a cursor is lost. */
const MAX_DONE = 200;
/** The first line of a run's message: "[antiphon · /fix-bug: Fix the login · 1a2b3c4d]". */
const RUN_LABEL = /^\[[^\]\n]* · ([0-9a-f]{8})\]/i;
/** The chat that is picked, in a file of its own. */
const PICK = 'pick.json';

/** A chat in the last list, by its number there. Kept by id, so that a pick survives a new list. */
interface Listed {
  window: string;
  chat: string;
  title: string;
}

/** What the router keeps between ticks, also for the window that takes over from it. */
export interface RouterState {
  /** Where the place was read up to. Only for the place it was read for. */
  place?: string;
  cursor?: string;
  from?: string;
  done: string[];
  list: Listed[];
  pick?: Listed;
  /** The assistant that plain messages go to, in the window of its project. */
  with?: { name: string; window: string };
}

export interface RouterHost {
  /** The remote chat, if the user chose one. */
  place(): AskPlace | undefined;
  messenger(place: AskPlace): Promise<Pick<Messenger, 'read' | 'post'>>;
  windows(): LiveWindow[];
  send(window: string, letter: Letter): void;
  /** Such as "MacBook Pro", at the top of lists, as two Macs may share a group. */
  mac: string;
  /** The Telegram bot's name, so that "/sessions@otherbot" is left to that one. */
  bot?(): Promise<string | undefined>;
  /** Whether this window still holds the router's lease, checked before each message. */
  stillOwner?(): boolean;
  now?(): number;
  problem(text: string): void;
}

/**
 * Reads the remote chat for all windows on the Mac: one window at a time does this, the one that holds its lease. It
 * answers the commands from the live registry, and hands every other message to the window that has the chat that
 * was picked, which types it into that chat and posts the answer itself. Only the chosen person's messages count.
 */
export class RemoteRouter {
  private busy = false;

  constructor(
    private readonly dir: string,
    private readonly host: RouterHost,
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

  /** What the router keeps, with the chat that is picked now, as `/use` set it. */
  state(): RouterState {
    const { pick: _p, with: _w, ...rest } = readJson<RouterState>(this.file()) ?? { done: [], list: [] };
    const picked = readJson<Pick<RouterState, 'pick' | 'with'>>(path.join(this.dir, PICK)) ?? {};
    return { ...rest, ...(picked.pick && { pick: picked.pick }), ...(picked.with && { with: picked.with }) };
  }

  /**
   * The rest of the state, which only the router writes. The pick has a file of its own, as a window that opens a
   * new chat for /new picks it too, and one write must not undo the other.
   */
  private save(state: RouterState, before: Pick<RouterState, 'pick' | 'with'>): void {
    const { pick, with: w, ...rest } = state;
    writeJson(this.file(), rest);
    if (JSON.stringify([pick, w]) !== JSON.stringify([before.pick, before.with])) writeJson(path.join(this.dir, PICK), { ...(pick && { pick }), ...(w && { with: w }) });
  }

  private async pass(): Promise<void> {
    const place = this.host.place();
    if (!place) return;
    const key = `${place.on}:${place.channel}:${place.person}`;
    let state = this.state();
    // Another chat was chosen: nothing of the old one counts there.
    if (state.place !== key) state = { place: key, done: [], list: [], from: new Date(this.now() - FIRST_LOOK_MS).toISOString() };
    const api = await this.host.messenger(place);
    // Replies too: in the remote chat, a reply to one of the bot's answers is for the chat, unless it answers a question.
    const { messages, cursor } = await api.read(place.channel, { from: state.from ?? new Date(this.now() - FIRST_LOOK_MS).toISOString(), cursor: state.cursor, word: '', replies: true });
    const bot = await this.host.bot?.().catch(() => undefined);
    const from: From = { on: place.on, channel: place.channel, person: place.person };
    for (const m of messages) {
      // Another window may have taken over meanwhile, as a slow messenger can outlast a heartbeat: it handles the rest.
      if (this.host.stillOwner && !this.host.stillOwner()) return;
      // Read again for each message: the done list and the pick may have changed in another window.
      const now = this.state();
      if (now.place === key) state = now;
      if (state.done.includes(m.id)) continue;
      state = { ...state, done: [...state.done, m.id].slice(-MAX_DONE) };
      const before = { pick: state.pick, with: state.with };
      // Saved first: a message is handled at most once, also if posting the answer fails.
      this.save(state, before);
      const whose = this.whose(m, place);
      if (whose === 'over') await api.post(place.channel, 'That question is not waiting any more, so it did not go into the chat. /waiting lists what waits now.').catch((err: unknown) => this.host.problem(`The remote chat: ${(err as Error).message}`));
      if (whose !== 'chat') continue;
      state = await this.handle(m, state, from, bot, (text) => api.post(place.channel, text));
      this.save(state, before);
    }
    if (this.host.stillOwner && !this.host.stillOwner()) return;
    const last = this.state();
    this.save({ ...(last.place === key ? last : state), ...(cursor && { cursor }) }, last);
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

  private async handle(m: Message, state: RouterState, from: From, bot: string | undefined, post: (text: string) => Promise<string>): Promise<RouterState> {
    // A voice message can hear the wrong word, so only writing is a command.
    const parsed = m.spoken ? undefined : parseCommand(m.text, bot);
    // A pick on the other Mac's bot: this Mac drops its own, so that only one Mac acts on what comes next.
    if (parsed && 'other' in parsed) return /^\s*\/use@/i.test(m.text) ? { ...state, pick: undefined, with: undefined } : state;
    const windows = this.host.windows();
    const say = async (text: string) => void (await post(text).catch((err: unknown) => this.host.problem(`The remote chat: ${(err as Error).message}`)));
    if (parsed) {
      const done = await this.command(parsed.command, parsed.slashed, state, windows, from, say);
      if (done) return done;
    }
    // An assistant that the user talks to comes first, then the chat they picked.
    if (state.with) {
      const w = windows.find((x) => x.id === state.with!.window && x.assistants.includes(state.with!.name));
      if (!w) {
        await say(`${state.with.name} is no longer open, so I stopped talking to it. /assistants lists the others.`);
        return { ...state, with: undefined };
      }
      this.host.send(w.id, { kind: 'ask', assistant: state.with.name, text: m.text, from, author: m.author });
      return state;
    }
    if (!state.pick) {
      const list = listOf(windows);
      await say(list.length ? `${this.sessions(windows, list)}\n\nPick one with /use and its number, then write again.` : this.sessions(windows, list));
      return { ...state, list };
    }
    const w = windows.find((x) => x.id === state.pick!.window);
    const chat = w?.chats.find((c) => c.id === state.pick!.chat);
    if (!w || !chat) {
      const list = listOf(windows);
      await say(`“${state.pick.title}” is no longer open.\n\n${this.sessions(windows, list)}`);
      return { ...state, pick: undefined, list };
    }
    if (chat.busy || chat.waiting) await say(`[${w.project || 'no folder'} · ${chat.title}] is busy. Your message goes in when it has finished.`);
    this.host.send(w.id, { kind: 'say', chat: chat.id, text: m.text, from });
    return state;
  }

  /** Undefined if it isn't one after all, so that it goes on as a message. */
  private async command(c: Command, slashed: boolean, state: RouterState, windows: LiveWindow[], from: From, say: (text: string) => Promise<void>): Promise<RouterState | undefined> {
    switch (c.kind) {
      case 'help':
        await say(HELP);
        return state;
      case 'sessions': {
        const list = listOf(windows);
        await say(this.sessions(windows, list));
        return { ...state, list };
      }
      case 'use': {
        const list = state.list.length ? state.list : listOf(windows);
        const picked = list[c.n - 1];
        const w = picked && windows.find((x) => x.id === picked.window);
        if (!picked || !w?.chats.some((x) => x.id === picked.chat)) {
          if (!slashed) return undefined;
          await say(`There is no chat ${c.n} now.\n\n${this.sessions(windows, listOf(windows))}`);
          return { ...state, list: listOf(windows) };
        }
        await say(`Now talking to [${w.project || 'no folder'} · ${picked.title}]. Write what you want it to do.`);
        return { ...state, list, pick: picked, with: undefined };
      }
      case 'unuse':
        await say('No chat is picked now. /sessions lists them.');
        return { ...state, pick: undefined, with: undefined };
      case 'new': {
        const w = windows.find((x) => x.project.toLowerCase() === c.project.toLowerCase());
        if (!w) {
          if (!slashed) return undefined;
          await say(`No window has the project ${c.project} open. These do: ${windows.map((x) => x.project).filter(Boolean).join(', ') || 'none'}.`);
          return state;
        }
        this.host.send(w.id, { kind: 'new', from });
        return { ...state, with: undefined };
      }
      case 'waiting': {
        const asks = windows.flatMap((w) => asksIn([w], from.on, from.channel));
        await say(asks.length ? `${this.header()}: ${asks.length} waiting for you\n${asks.map((a) => `- ${a.label}`).join('\n')}\n\nReply to the question, or write its id and your answer, such as “${asks[0].tag?.slice(0, 4) ?? '1a2b'} yes”.` : 'Nothing waits for you here.');
        return state;
      }
      case 'assistants': {
        const lines = windows.filter((w) => w.assistants.length).map((w) => `- ${w.project || 'no folder'}: ${w.assistants.join(', ')}`);
        await say(lines.length ? `Assistants of the open projects:\n${lines.join('\n')}\n\n/ask name your question, or /with name to keep talking to one.` : 'The open projects have no assistants.');
        return state;
      }
      case 'ask':
      case 'with': {
        const found = this.assistant(c.name, state, windows);
        if (typeof found === 'string') {
          if (!slashed) return undefined;
          await say(found);
          return state;
        }
        if (c.kind === 'with') {
          await say(`Now talking to ${c.name} of ${found.project || 'no folder'}. /with off stops that.`);
          return { ...state, with: { name: c.name, window: found.id } };
        }
        this.host.send(found.id, { kind: 'ask', assistant: c.name, text: c.text, from, author: 'you' });
        return state;
      }
      case 'without':
        await say(state.pick ? `Back to [${state.pick.title}].` : 'Not talking to an assistant now.');
        return { ...state, with: undefined };
      case 'resume': {
        const holders = windows.filter((w) => w.runs.some((r) => r.id.startsWith(c.run)));
        const ids = new Set(holders.flatMap((w) => w.runs.filter((r) => r.id.startsWith(c.run)).map((r) => r.id)));
        if (ids.size !== 1) {
          await say(ids.size ? `“${c.run}” is the start of more than one run. Write more of its id.` : `No open window knows a run that starts with ${c.run}.`);
          return state;
        }
        this.host.send(holders[0].id, { kind: 'resume', run: [...ids][0], ...(c.with && { with: c.with }), from });
        return state;
      }
      case 'schedules': {
        const lines = windows.flatMap((w) => w.schedules.map((s) => `- ${w.project || 'no folder'}: ${s.name}, ${s.next ? `next ${new Date(s.next).toLocaleString()}` : 'not again'}`));
        await say(lines.length ? `Schedules:\n${lines.join('\n')}\n\n/run name starts one now.` : 'There are no schedules, or the scheduler is off. Turn it on under Preferences in VS Code.');
        return state;
      }
      case 'run': {
        const holders = windows.filter((w) => w.schedules.some((s) => s.name.toLowerCase() === c.name.toLowerCase()));
        if (holders.length !== 1) {
          if (!slashed) return undefined;
          await say(holders.length ? `More than one project has a schedule named ${c.name}.` : `There is no schedule named ${c.name}. /schedules lists them.`);
          return state;
        }
        const s = holders[0].schedules.find((x) => x.name.toLowerCase() === c.name.toLowerCase())!;
        this.host.send(holders[0].id, { kind: 'schedule', schedule: s.id, from });
        return state;
      }
    }
  }

  /** The window of the project that has an assistant of this name: of the picked chat's project, if several have one. */
  private assistant(name: string, state: RouterState, windows: LiveWindow[]): LiveWindow | string {
    const holders = windows.filter((w) => w.assistants.some((a) => a.toLowerCase() === name.toLowerCase()));
    if (!holders.length) return `No open project has an assistant named ${name}. /assistants lists them.`;
    if (holders.length === 1) return holders[0];
    const picked = holders.find((w) => w.id === state.pick?.window);
    // Two windows of the same project are the same assistant.
    if (picked || new Set(holders.map((w) => w.folder)).size === 1) return picked ?? holders[0];
    return `${name} is in more than one project: ${holders.map((w) => w.project).join(', ')}. Pick a chat of the project first with /use.`;
  }

  /** The numbered list of open chats, headed by the Mac's name. */
  private sessions(windows: LiveWindow[], list: Listed[]): string {
    if (!list.length) return `${this.header()}: no chats are open. Open VS Code and the Antiphon panel first.`;
    const lines = list.map((l, i) => {
      const w = windows.find((x) => x.id === l.window)!;
      const c = w.chats.find((x) => x.id === l.chat)!;
      const app = windows.some((x) => x.app !== w.app) ? ` (${w.app.replace(/^Visual Studio Code\s*-?\s*/, '') || 'VS Code'})` : '';
      return `${i + 1}. ${w.project || 'no folder'}${app} · ${c.title} · ${c.agent}${c.model ? `, ${c.model}` : ''} · ${c.waiting ? 'waits for you' : c.busy ? 'busy' : 'idle'}`;
    });
    return `${this.header()}: ${list.length} open chat${list.length === 1 ? '' : 's'}\n${lines.join('\n')}`;
  }

  private header(): string {
    return this.host.mac;
  }

  private file(): string {
    return path.join(this.dir, 'state.json');
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }
}

/** All chats of all windows, in a stable order. */
export function listOf(windows: LiveWindow[]): Listed[] {
  return windows.flatMap((w) => w.chats.map((c) => ({ window: w.id, chat: c.id, title: c.title })));
}

/** A window picks the chat it just opened for the user, as if they had written /use. */
export function pickChat(dir: string, pick: Listed): void {
  writeJson(path.join(dir, PICK), { pick });
}
