import {
  MaybePosted,
  MAX_TEXT,
  partsOf,
  postParts,
  taggedBy,
  type Account,
  type Channel,
  type Message,
  type Messenger,
  type Person,
  type ReadOptions,
  type Reply,
} from '@antiphon/shared/messengers/api';
import type { Clip, Clips } from '../voice/clips';
import { formWith, hasWord, pictureFile, Spoken, voiceFile } from './spoken';
import type { TakenUpdates } from './taken';

export const NEW_BOT = 'https://t.me/BotFather';
/** Telegram takes 4096, and the mention needs some. */
const MAX_POST = 4000;
/** Telegram takes 1024 below a voice message. */
const MAX_CAPTION = 1000;
const PAGE = 100;
/** So many stay for another Mac that uses the same bot. */
const KEEP = 50;
const MAX_PAGES = 10;
const BUSY_MS = 700;
const TRIES = 4;

export interface TelegramAccount extends Account {
  /** The bot's name without "@". */
  bot: string;
}

export const botUrl = (bot: string): string => `https://t.me/${encodeURIComponent(bot)}`;

/**
 * Telegram's Bot API. There is no thread and no list of chats: the bot only gets what was written in the last 24 hours.
 * So a chat is known once someone wrote there, and only a reply to the very message counts as its answer: several
 * workflows can ask in the same chat, and a plain "yes" could approve the wrong one.
 */
export class Telegram implements Messenger {
  private looking: Promise<any[]> | undefined;
  /** The newest update that this window put in the journal. */
  private journaled = 0;
  private readonly voice: Spoken | undefined;
  /** Messages that were posted as one, by the last of them. A reply to any of them counts. */
  private readonly posted = new Map<string, string[]>();

  constructor(
    private readonly token: string,
    private readonly get: typeof fetch = fetch,
    private readonly busyMs = BUSY_MS,
    private readonly taken?: TakenUpdates,
    clips?: Clips,
    log?: (text: string) => void,
    /**
     * Whether this window may read the bot now. Telegram answers only one reader at a time, so of the windows on a Mac
     * only the owner of the bot's lease reads it, and writes all it reads to the shared journal. The others read only
     * the journal. Without this, every window reads Telegram itself, as before.
     */
    private readonly mayRead?: () => boolean,
  ) {
    this.voice = clips && new Spoken('Telegram', clips, get, log);
  }

  /** Throws if the token isn't one that works, or if another program gets what is written to the bot. */
  static async signIn(token: string, get?: typeof fetch): Promise<TelegramAccount> {
    if (!/^\d+:[\w-]{20,}$/.test(token)) throw new Error('that is not a bot token. BotFather sends it when the bot is made, and it looks like 123456:ABC….');
    const api = new Telegram(token, get);
    const me = await api.call('getMe');
    if ((await api.call('getWebhookInfo')).url) throw new Error('another service gets the messages of this bot. Make a new one for Antiphon with BotFather.');
    return { token, team: `@${me.username}`, bot: String(me.username) };
  }

  async channels(): Promise<Channel[]> {
    const found = new Map<string, Channel>();
    for (const u of await this.updates()) {
      const chat = (u.message ?? u.my_chat_member)?.chat;
      if (!chat || chat.type === 'channel') continue;
      const id = String(chat.id);
      if (['left', 'kicked'].includes(u.my_chat_member?.new_chat_member?.status)) found.delete(id);
      else found.set(id, { id, name: chat.title ? String(chat.title) : `${nameOf(chat)} (private)` });
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async read(channel: string, { from, cursor, word, latest = 0, replies = false }: ReadOptions): Promise<{ messages: Message[]; cursor?: string }> {
    const me = this.token.split(':')[0];
    const bot = await this.call('getMe');
    await this.checkSight(channel, bot, me);
    const all = (await this.updates()).map((u) => u.message).filter((m) => m && String(m.chat.id) === channel);
    const isNew = (m: any) => (cursor ? m.message_id > Number(cursor) : m.date * 1000 >= Date.parse(from));
    // A reply to the bot belongs to a question of a workflow, and Start only opens the chat.
    const toBot = (m: any) => String(m.reply_to_message?.from?.id) === me;
    const theirs = all.filter((m) => (replies || !toBot(m)) && !/^\/start(@\w+)?(\s|$)/.test(textOf(m)) && (textOf(m) || fileOf(m)));
    const before = theirs.filter((m) => !isNew(m));
    // Of the old voice messages only the last ones are listened to.
    const old = latest ? before.filter((m, i) => (textOf(m) ? hasWord({ text: textOf(m) }, word) : i >= before.length - latest)).slice(-latest) : [];
    const found: any[] = [];
    const said = new Map<any, Reply>();
    for (const m of [...old, ...theirs.filter(isNew)]) {
      const it = await this.wordsOf(m);
      // One that could not be understood comes too, or it would be lost without a word.
      if (!it.problem && !hasWord(it, word)) continue;
      found.push(m);
      said.set(m, it);
    }
    const isTeam = found.length ? await this.team(channel) : () => false;
    const messages = found.map((m): Message => {
      const app = !!(m.sender_chat || m.from?.is_bot);
      const { text, spoken } = said.get(m)!;
      const file = fileOf(m);
      return {
        id: String(m.message_id),
        text,
        ...(file && !(spoken && text) && { file }),
        ...(spoken && { spoken }),
        author: m.sender_chat ? String(m.sender_chat.title ?? 'a channel') : nameOf(m.from),
        ...(app && { app }),
        trusted: !app && isTeam(String(m.from.id)),
        url: urlOf(m, String(bot.username)),
        ...(m.from && { authorId: String(m.from.id) }),
        ...(replies && toBot(m) && { replyTo: String(m.reply_to_message.message_id), replyToLine: firstLine(m.reply_to_message) }),
        at: new Date(m.date * 1000).toISOString(),
      };
    });
    const last = Math.max(Number(cursor ?? 0), ...all.map((m) => m.message_id));
    return { messages, cursor: last ? String(last) : undefined };
  }

  /** What was written, or said in a voice message. */
  private async wordsOf(m: any): Promise<Reply> {
    const text = textOf(m).slice(0, MAX_TEXT);
    if (text || !m.voice || !this.voice) return { text };
    const { file_id, file_unique_id, duration } = m.voice;
    return this.voice.listen(file_unique_id, duration, async () => `https://api.telegram.org/file/bot${this.token}/${(await this.call('getFile', { file_id })).file_path}`);
  }

  /** In a group a bot gets only commands and replies to it, unless it may see more. Otherwise nothing would come, without a word. */
  private async checkSight(channel: string, bot: any, me: string): Promise<void> {
    if (isPrivate(channel) || bot.can_read_all_group_messages) return;
    const { status } = await this.call('getChatMember', { chat_id: channel, user_id: Number(me) });
    if (status !== 'administrator')
      throw new Error(
        'The Telegram bot does not see what is written in this group. Make it an administrator there. Or send /setprivacy to BotFather, choose Disable, and add the bot to the group again.',
      );
  }

  /** The person of a chat, and in a private group everybody, as someone let them in. Anyone can join a public one, or come from the channel that it belongs to. */
  private async team(channel: string): Promise<(id: string) => boolean> {
    if (isPrivate(channel)) return (id) => id === channel;
    const chat = await this.call('getChat', { chat_id: channel });
    if (!chat.username && !chat.active_usernames?.length && !chat.linked_chat_id) return () => true;
    const admins: any[] = await this.call('getChatAdministrators', { chat_id: channel });
    return (id) => admins.some((a) => String(a.user?.id) === id);
  }

  /** In a group its administrators, and who wrote something that the bot could see. */
  async members(channel: string): Promise<Person[]> {
    if (isPrivate(channel)) return [personOf(await this.call('getChat', { chat_id: channel }))];
    const admins: any[] = await this.call('getChatAdministrators', { chat_id: channel });
    const writers = (await this.updates()).filter((u) => String(u.message?.chat.id) === channel).map((u) => u.message.from);
    const people = [...admins.map((a) => a.user), ...writers].filter((p) => p && !p.is_bot).map(personOf);
    return [...new Map(people.map((p) => [p.id, p])).values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async replyBy(person: string, channel: string, _thread: string, after: string, tag?: string, plain = false): Promise<Reply | undefined> {
    const asked = this.posted.get(after) ?? [after];
    const mine = (await this.updates()).map((u) => u.message).filter((m) => m && String(m.chat.id) === channel && String(m.from?.id) === person && !m.from.is_bot && !m.via_bot && !m.sender_chat);
    const theirs = mine.find((m) => asked.includes(String(m.reply_to_message?.message_id)) && (textOf(m) || (m.voice && this.voice)));
    if (theirs) return this.wordsOf(theirs);
    if (!tag && !plain) return undefined;
    // Message ids of a chat only grow, so a later one is new. One that replies to something else belongs there.
    for (const m of mine) {
      if (m.message_id <= Number(after) || m.reply_to_message) continue;
      const found = tag && taggedBy(textOf(m), tag);
      if (found) return { text: found.text.slice(0, MAX_TEXT), tagged: found.tagged };
      // A command such as /sessions is for the remote chat, never an answer.
      if (plain && textOf(m) && !textOf(m).startsWith('/')) return { text: textOf(m).slice(0, MAX_TEXT), plain: true };
    }
    return undefined;
  }

  /**
   * Says which message has to be replied to: the last one, if it was too long for one. A voice message has the text
   * below it, or comes before it if that is too long. Without a sound the text goes alone, as somebody waits for an answer.
   */
  async post(channel: string, text: string, { thread, to, aloud }: { thread?: string; to?: string; aloud?: string } = {}): Promise<string> {
    // Reading first shows whether Telegram can be reached, and which way: a post must not be tried twice.
    await this.call('getMe');
    const sound = aloud && (await this.voice?.speak(aloud).catch(this.voice.failed));
    const html = (part: string, isLast: boolean) => `${to && !isPrivate(channel) && isLast ? `<a href="tg://user?id=${to}">For you</a>: ` : ''}${asHtml(part)}`;
    const about = (isLast: boolean) => ({
      chat_id: channel,
      ...(thread && { reply_parameters: { message_id: Number(thread), allow_sending_without_reply: true } }),
      // Their app then answers this message without another tap. A note that asks for nothing has nobody to notify.
      ...(to && isLast && { reply_markup: { force_reply: true, ...(!isPrivate(channel) && { selective: true }) } }),
    });
    const before: string[] = [];
    if (sound) {
      const fits = text.length <= MAX_CAPTION;
      try {
        const id = await this.sendVoice(sound, { ...about(fits), ...(fits && { caption: html(text, true), parse_mode: 'HTML' }) });
        if (fits) return id;
        before.push(id);
      } catch (err) {
        // They may not want voice messages. But if it can be there already, the question must not come twice.
        if (fits && err instanceof MaybePosted) throw err;
        this.voice!.failed(err);
      }
    }
    const parts = partsOf(text, MAX_POST);
    const ids = await postParts(parts, async (part, i) => {
      const isLast = i === parts.length - 1;
      return String((await this.call('sendMessage', { ...about(isLast), text: html(part, isLast), parse_mode: 'HTML', link_preview_options: { is_disabled: true } })).message_id);
    });
    const id = ids.at(-1)!;
    this.posted.set(id, [...before, ...ids]);
    return id;
  }

  /** Here a voice message that can't be made or sent is a problem: the user chose it, and can send only the text. */
  async reply(channel: string, message: string, text: string, aloud = false): Promise<void> {
    await this.call('getMe');
    const sound = aloud && (await this.voice?.speak(text));
    const fits = sound && text.length <= MAX_CAPTION;
    const parts = fits ? [] : partsOf(text, MAX_POST);
    await postParts([...(sound ? [''] : []), ...parts], async (part, i) => {
      const about = { chat_id: channel, ...(!i && { reply_parameters: { message_id: Number(message), allow_sending_without_reply: true } }) };
      if (sound && !i) return this.sendVoice(sound, { ...about, ...(fits && { caption: text }) });
      return String((await this.call('sendMessage', { ...about, text: part, link_preview_options: { is_disabled: true } })).message_id);
    });
  }

  async postPicture(channel: string, file: string, text: string): Promise<void> {
    await this.call('getMe');
    const fits = text.length <= MAX_CAPTION;
    await this.call('sendPhoto', { chat_id: channel, ...(fits && { caption: asHtml(text), parse_mode: 'HTML' }) }, { name: 'photo', ...pictureFile(file) });
    if (!fits) await this.post(channel, text);
  }

  private async sendVoice(sound: Clip, params: Record<string, unknown>): Promise<string> {
    return String((await this.call('sendVoice', { ...params, duration: Math.round(sound.seconds) }, { name: 'voice', ...voiceFile(sound) })).message_id);
  }

  /** Telegram answers only one at a time, so whoever asks meanwhile gets the same. */
  private updates(): Promise<any[]> {
    if (this.mayRead && !this.mayRead()) return Promise.resolve(this.taken?.read() ?? []);
    // A window that lost the lease while it read, as when its poll met the new owner's, reads the journal instead.
    const look = () => this.look().catch((err: unknown) => (this.mayRead && !this.mayRead() ? (this.taken?.read() ?? []) : Promise.reject(err)));
    this.looking ??= look().finally(() => (this.looking = undefined));
    return this.looking;
  }

  /** The owner of the bot reads it now and then, for the other windows, also when nothing in its own window waits. */
  async pump(): Promise<void> {
    await this.updates();
  }

  /**
   * What was written lately, the oldest first. It is left there, as another window may wait for a reply too,
   * unless there is so much that the newest would no longer come.
   */
  private async look(): Promise<any[]> {
    const all = new Map<number, any>();
    let offset: number | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const some: any[] = await this.call('getUpdates', { limit: PAGE, timeout: 0, allowed_updates: ['message', 'my_chat_member'], ...(offset !== undefined && { offset }) });
      for (const u of some) all.set(u.update_id, u);
      // The other windows read only the journal, so the owner puts there all that is new to it.
      const fresh = this.mayRead ? some.filter((u) => u.update_id > this.journaled) : [];
      if (fresh.length) {
        this.taken?.add(fresh);
        this.journaled = fresh.at(-1).update_id;
      }
      if (some.length < PAGE) break;
      // With the next question Telegram deletes the ones before.
      this.taken?.add(some.slice(0, PAGE - KEEP));
      offset = some[PAGE - KEEP].update_id;
    }
    // Read last: what another window took meanwhile is there then.
    for (const u of this.taken?.read() ?? []) all.set(u.update_id, u);
    return [...all.values()].sort((a, b) => a.update_id - b.update_id);
  }

  private async call(method: string, params: Record<string, unknown> = {}, file?: { name: string } & Parameters<typeof formWith>[2]): Promise<any> {
    const posts = method.startsWith('send');
    const { type, body } = file ? formWith(params, file.name, file) : { type: 'application/json', body: JSON.stringify(params) };
    const lost = () => new MaybePosted('It is not clear whether Telegram got it. Look in the chat.');
    for (let tried = 1; ; tried++) {
      let r: Response;
      try {
        r = await this.get(`https://api.telegram.org/bot${this.token}/${method}`, {
          method: 'POST',
          headers: { 'content-type': type },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(file ? 30_000 : 20_000),
        });
      } catch {
        // Its address holds the token, so nothing of the error is shown.
        throw posts ? lost() : new Error('Telegram can not be reached.');
      }
      const answer: any = await r.json().catch(() => undefined);
      if (answer?.ok) return answer.result;
      if (posts && (r.status >= 500 || !answer)) throw lost();
      // Two windows looked at the same moment.
      if (r.status === 409 && !/webhook/i.test(answer?.description) && tried < TRIES) {
        await new Promise((done) => setTimeout(done, this.busyMs * (0.5 + Math.random())));
        continue;
      }
      throw new Error(problemOf(r.status, answer));
    }
  }
}

function problemOf(status: number, answer: any): string {
  if (status === 401 || status === 404) return 'Telegram does not accept this token. Connect Telegram again with the one that BotFather gives you.';
  if (status === 403) return 'The Telegram bot may not write there. Open the chat with it and press Start, or add it to the group again.';
  if (status === 409) return 'Another program gets the messages of this Telegram bot. Use a bot of its own for Antiphon.';
  if (status === 429) return 'Telegram asks to wait a little. Try again in a minute.';
  if (answer?.parameters?.migrate_to_chat_id) return 'This Telegram group has a new id. Choose it again.';
  if (/chat not found/i.test(answer?.description)) return 'The Telegram bot does not know this chat. Write something to it there and choose the chat again.';
  return `Telegram answered: ${answer?.description ?? status}`;
}

const textOf = (m: any): string => String(m.text ?? m.caption ?? '').trim();
/** Undefined for a note of Telegram itself, such as that someone joined. */
function fileOf(m: any): string | undefined {
  const file = m.document ?? m.audio ?? m.video;
  if (file) return String(file.file_name ?? 'without a name');
  return m.photo ? 'a picture' : m.voice ? 'a voice message' : m.video_note ? 'a video message' : undefined;
}
/** Only bigger groups have an address for each message. */
function urlOf({ chat, message_id }: any, bot: string): string {
  if (isPrivate(String(chat.id))) return botUrl(bot);
  if (chat.username) return `https://t.me/${chat.username}/${message_id}`;
  return String(chat.id).startsWith('-100') ? `https://t.me/c/${String(chat.id).slice(4)}/${message_id}` : '';
}

/** The chat of the bot with one person has the id of that person; the ids of groups are negative. */
const isPrivate = (chat: string) => !chat.startsWith('-');
const nameOf = (p: any): string => [p.first_name, p.last_name].filter(Boolean).join(' ') || String(p.username ?? p.id);
const personOf = (p: any): Person => ({ id: String(p.id), name: p.username && p.username !== nameOf(p) ? `${nameOf(p)} (${p.username})` : nameOf(p) });

const asHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/^#{1,6} +(.+)$/gm, (_, title: string) => `<b>${title.replace(/\*\*/g, '')}</b>`)
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '<b>$1</b>');

/** Of a message that the bot posted. */
function firstLine(m: any): string {
  return String(m.text ?? m.caption ?? '')
    .split('\n')[0]
    .slice(0, 200);
}
