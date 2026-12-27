import type { Clip, Clips } from '../voice/clips';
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
import { formWith, hasWord, pictureFile, Spoken, voiceFile } from './spoken';

export const NEW_APP = 'https://discord.com/developers/applications';
const API = 'https://discord.com/api/v10';
/** Discord takes no more in one message. */
const MAX_POST = 2000;
const MAX_SERVERS = 20;
const MAX_PEOPLE = 40;
const AT_ONCE = 5;
const PAGE = 100;
const MAX_PAGES = 5;
const MAX_WAIT_S = 5;
/** The channel list shows a thread for so long after its last message. A later question opens it again. */
const WEEK_MINUTES = 10_080;
const TEXT_CHANNEL = 0;
/** What people write: a message, or an answer to one. */
const KINDS = [0, 19];
const NO_PREVIEWS = 1 << 2;
const IS_VOICE = 1 << 13;
/** Where Discord keeps files. */
const FILES = /^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//;
/** The bot may read what others write. The second one is for bots that few servers use. */
const READS_TEXT = (1n << 18n) | (1n << 19n);
const VIEW = 1n << 10n;
const ADMIN = 1n << 3n;
/** Administrator, Manage Server */
const MANAGES = ADMIN | (1n << 5n);
/** View Channel, Send Messages, Attach Files, Read Message History, Create Public Threads, Send Messages in Threads, Send Voice Messages. */
const RIGHTS = VIEW | (1n << 11n) | (1n << 15n) | (1n << 16n) | (1n << 35n) | (1n << 38n) | (1n << 46n);

const SWITCH_ON = 'On discord.com/developers/applications, open your app, then Bot, switch on Message Content Intent and save.';
/** Bots that were added before there were voice messages may lack them. */
const NO_FILES = 'The Discord bot may not send pictures here. It needs the right Attach Files: press Add to a server on the Connectors page again.';
const NO_VOICE = 'The Discord bot may not send voice messages here. It needs the rights Attach Files and Send Voice Messages: press Add to a server on the Connectors page again, or send only text.';
const PROBLEMS: Record<number, string> = {
  10003: 'This Discord channel no longer exists. Choose another one.',
  50001: 'The Discord bot does not see this channel. Give it, or its role, the right View Channel there.',
  50013: 'The Discord bot may not write here. In this channel it needs View Channel, Send Messages, Read Message History, Create Public Threads and Send Messages in Threads.',
  40333: 'Discord does not let this request through. Try again later.',
};

export interface DiscordAccount extends Account {
  /** The id of the app, for the link that adds it to a server. */
  app: string;
}

/** Discord's page that adds the bot to a server, with only the rights that are needed. */
export const inviteUrl = (app: string): string => `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(app)}&scope=bot&permissions=${RIGHTS}`;

class Refused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Discord's web API, as a bot. Only `post` and `reply` change something. */
export class Discord implements Messenger {
  private me: string | undefined;
  private readonly voice: Spoken | undefined;

  constructor(
    private readonly token: string,
    private readonly get: typeof fetch = fetch,
    clips?: Clips,
    log?: (text: string) => void,
  ) {
    this.voice = clips && new Spoken('Discord', clips, get, log);
  }

  /** Throws if the token isn't one that works, or if the bot could not read a reply. */
  static async signIn(token: string, get?: typeof fetch): Promise<DiscordAccount> {
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new Error('that is not a bot token. It is under Bot, Reset Token, not under General Information or OAuth2.');
    const app = await new Discord(token, get).look('/applications/@me');
    // Without it, every reply arrives without its text.
    if (!(BigInt(app.flags_new ?? app.flags ?? 0) & READS_TEXT)) throw new Error(`the bot can not read replies yet. ${SWITCH_ON} Then connect again.`);
    return { token, team: String(app.name ?? 'Discord'), app: String(app.id) };
  }

  async channels(): Promise<Channel[]> {
    const servers: any[] = (await this.look('/users/@me/guilds')).slice(0, MAX_SERVERS);
    const found: Channel[] = [];
    // Discord leaves out what the bot can not see.
    for (const s of servers) {
      for (const c of await this.look(`/guilds/${s.id}/channels`)) {
        if (c.type === TEXT_CHANNEL) found.push({ id: String(c.id), name: servers.length > 1 ? `${c.name} (${s.name})` : String(c.name) });
      }
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  async read(channel: string, { from, cursor, word, latest = 0 }: ReadOptions): Promise<{ messages: Message[]; cursor?: string }> {
    this.me ??= String((await this.look('/users/@me')).id);
    const since = BigInt(cursor ?? idAt(from));
    // The latest first, back to where it was read last.
    const all: any[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const some: any[] = await this.look(`/channels/${channel}/messages?limit=${PAGE}${all.length ? `&before=${all.at(-1).id}` : ''}`);
      all.push(...some);
      if (some.length < PAGE || BigInt(some.at(-1).id) <= since) break;
    }
    const isNew = (m: any) => BigInt(m.id) > since;
    const theirs = all.filter((m) => KINDS.includes(m.type) && String(m.author?.id) !== this.me);
    const people = theirs.filter((m) => isNew(m) && !isApp(m));
    // Not for a single one, which can be of a kind that is not known here.
    if (people.some(isBare) && !people.some((m) => m.content?.trim())) throw new Error(`Messages from Discord arrive without their text. ${SWITCH_ON}`);
    // Of the old voice messages only the last ones are listened to.
    const old = theirs
      .filter((m) => !isNew(m))
      .filter((m, i) => (voiceOf(m) ? i < latest : hasWord({ text: textOf(m) }, word)))
      .slice(0, latest);
    const found: any[] = [];
    const said = new Map<any, Reply>();
    for (const m of [...theirs.filter(isNew), ...old].reverse()) {
      const it = await this.wordsOf(m, textOf(m));
      // One that could not be understood comes too, or it would be lost without a word.
      if (!it.problem && !hasWord(it, word)) continue;
      found.push(m);
      said.set(m, it);
    }
    if (!found.length) return { messages: [], cursor: newest(all, isNew) ?? cursor };
    const place = await this.look(`/channels/${channel}`);
    const isTeam = await this.team(
      place,
      found.filter((m) => !isApp(m)).map((m) => String(m.author.id)),
    );
    const messages = found.map((m): Message => ({
      id: String(m.id),
      ...fileOf(m, said.get(m)!),
      author: String(m.author.global_name || m.author.username),
      ...(isApp(m) && { app: true }),
      trusted: !isApp(m) && isTeam(String(m.author.id)),
      authorId: String(m.author.id),
      url: `https://discord.com/channels/${place.guild_id}/${channel}/${m.id}`,
      at: new Date(m.timestamp).toISOString(),
    }));
    return { messages, cursor: newest(all, isNew) ?? cursor };
  }

  /** `text` is what was written. Without one, it can be a voice message. */
  private async wordsOf(m: any, text: string): Promise<Reply> {
    const voice = voiceOf(m);
    if (text.trim() || !voice || !this.voice) return { text: text.trim().slice(0, MAX_TEXT) };
    return this.voice.listen(String(voice.id), Number(voice.duration_secs), async () => {
      if (!FILES.test(voice.url)) throw new Error('the voice message is not kept by Discord');
      return voice.url;
    });
  }

  /**
   * Whoever can manage the server, and in a private channel everybody, as someone let them in. A server has no list of
   * colleagues, and anyone may join a public one. In a community even its members' role is often given to anyone.
   */
  private async team(place: any, authors: string[]): Promise<(id: string) => boolean> {
    if (!place.guild_id) return () => false;
    const [server, app] = await Promise.all([this.look(`/guilds/${place.guild_id}`), this.look('/applications/@me')]);
    const rights = new Map<string, bigint>((server.roles ?? []).map((r: any) => [String(r.id), BigInt(r.permissions)]));
    // The role of everybody has the id of the server.
    const everybody = (place.permission_overwrites ?? []).find((o: any) => String(o.id) === String(server.id));
    const base = rights.get(String(server.id)) ?? VIEW;
    // Nothing is hidden from administrators.
    const seen = base & ADMIN || ((base & ~BigInt(everybody?.deny ?? 0)) | BigInt(everybody?.allow ?? 0)) & VIEW;
    if (!seen && !server.features?.includes('COMMUNITY')) return () => true;
    const team = new Set<string>([server.owner_id, ...makersOf(app)].map(String));
    const others = [...new Set(authors)].filter((id) => !team.has(id)).slice(0, MAX_PEOPLE);
    for (const p of await this.people(String(server.id), others)) {
      if (p.roles?.some((r: unknown) => (rights.get(String(r)) ?? 0n) & MANAGES)) team.add(String(p.user.id));
    }
    return (id) => team.has(id);
  }

  /** Without those who are not in the server. */
  private async people(server: string, ids: string[]): Promise<any[]> {
    const found: any[] = [];
    for (let i = 0; i < ids.length; i += AT_ONCE) found.push(...(await Promise.all(ids.slice(i, i + AT_ONCE).map((id) => this.look(`/guilds/${server}/members/${id}`).catch(goneAsNothing)))));
    return found.filter(Boolean);
  }

  /**
   * Who made the bot, who owns the server, and who wrote in the channel lately: the user is one of them.
   * A list of all members would need another right that Discord asks to be careful with.
   */
  async members(channel: string): Promise<Person[]> {
    const { guild_id: server } = await this.look(`/channels/${channel}`);
    if (!server) return [];
    const [app, { owner_id }, recent] = await Promise.all([this.look('/applications/@me'), this.look(`/guilds/${server}`), this.look(`/channels/${channel}/messages?limit=${PAGE}`)]);
    const writers = recent.filter((m: any) => !m.author?.bot && !m.webhook_id && KINDS.includes(m.type)).map((m: any) => m.author);
    const ids = [...new Set<string>([...makersOf(app), owner_id, ...writers.map((u: any) => u.id)].filter(Boolean).map(String))].slice(0, MAX_PEOPLE);
    const found = (await this.people(String(server), ids)).map((p): Person => ({ id: String(p.user.id), name: nameOf(p) }));
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** With `tag`, see `Messenger.replyBy`. The thread is a channel of its own, so the channel itself has none of its answers. */
  async replyBy(person: string, channel: string, thread: string, after: string, tag?: string, plain = false): Promise<Reply | undefined> {
    const by = (m: any) => String(m.author?.id) === person && !m.author.bot && !m.webhook_id;
    const all: any[] = await this.look(`/channels/${thread}/messages?after=${after}&limit=${PAGE}`);
    const theirs = all.reverse().filter((m) => by(m) && KINDS.includes(m.type));
    const m = theirs.find((x) => x.content?.trim() || (this.voice && voiceOf(x)));
    if (m) return this.wordsOf(m, m.content ? readable(m) : '');
    // The right to read was taken away since: they answered, and it looks as if they said nothing.
    if (theirs.some(isBare)) throw new Error(`Your reply on Discord arrives without its text. ${SWITCH_ON}`);
    if ((!tag && !plain) || channel === thread) return undefined;
    // Ids are times, so one in the channel after the question is newer. A reply to another message belongs to that one.
    const there: any[] = await this.look(`/channels/${channel}/messages?after=${after}&limit=${PAGE}`);
    for (const x of there.reverse()) {
      if (!by(x) || x.type !== 0 || !x.content) continue;
      const text = readable(x).trim();
      const found = tag && taggedBy(text, tag);
      if (found) return { text: found.text.slice(0, MAX_TEXT), tagged: found.tagged };
      if (plain && text && !text.startsWith('/')) return { text: text.slice(0, MAX_TEXT), plain: true };
    }
    return undefined;
  }

  /**
   * The first one opens the thread, which gets the id of the message. A voice message can have no text and mention nobody
   * there, so it comes after the text, and the question is asked also without it.
   */
  async post(channel: string, text: string, { thread, to, aloud }: { thread?: string; to?: string; aloud?: string } = {}): Promise<string> {
    // Reading first shows whether Discord can be reached, and which way: a post must not be tried twice.
    await this.look('/users/@me');
    const ids = await postParts(partsOf(`${to ? `<@${to}> ` : ''}${text}`, MAX_POST), async (content) => {
      const sent = await this.call('POST', `/channels/${thread ?? channel}/messages`, { content, flags: NO_PREVIEWS, allowed_mentions: { parse: [], users: to ? [to] : [] } });
      if (!thread) {
        await this.call('POST', `/channels/${channel}/messages/${sent.id}/threads`, { name: text.split('\n')[0].trim().slice(0, 100) || 'Antiphon', auto_archive_duration: WEEK_MINUTES }).catch(
          partly,
        );
        thread = String(sent.id);
      }
      return String(sent.id);
    });
    if (aloud && this.voice) {
      try {
        const clip = await this.voice.speak(aloud);
        if (clip) await this.say(thread!, clip);
      } catch (err) {
        this.voice.failed(err);
      }
    }
    return ids[0];
  }

  /**
   * The author is notified, as with any answer, and nobody else. Here the voice comes first: if it can't be sent, nothing
   * is posted yet, and the user, who chose it, can send only the text.
   */
  async reply(channel: string, message: string, text: string, aloud = false): Promise<void> {
    await this.look('/users/@me');
    const clip = aloud ? await this.voice?.speak(text) : undefined;
    await postParts([...(clip ? [''] : []), ...partsOf(text, MAX_POST)], async (content, i) => {
      const to = !i && { message_reference: { message_id: message, fail_if_not_exists: false } };
      if (clip && !i) return this.say(channel, clip, { allowed_mentions: { parse: [], replied_user: true }, ...to });
      const sent = await this.call('POST', `/channels/${channel}/messages`, { content, flags: NO_PREVIEWS, allowed_mentions: { parse: [], replied_user: !!to }, ...to });
      return String(sent.id);
    });
  }

  /** In the channel itself, as an answer to something written there. */
  async postPicture(channel: string, file: string, text: string): Promise<void> {
    await this.look('/users/@me');
    const [first, ...more] = partsOf(text, MAX_POST);
    await this.call(
      'POST',
      `/channels/${channel}/messages`,
      { content: first, allowed_mentions: { parse: [] }, attachments: [{ id: 0, filename: 'antiphon.jpg' }] },
      { ...pictureFile(file), problem: NO_FILES },
    );
    for (const content of more) await this.call('POST', `/channels/${channel}/messages`, { content, flags: NO_PREVIEWS, allowed_mentions: { parse: [] } });
  }

  private async say(channel: string, clip: Clip, more: object = {}): Promise<string> {
    const about = { id: 0, filename: 'voice.ogg', duration_secs: clip.seconds, waveform: Buffer.from(clip.shape).toString('base64') };
    return String((await this.call('POST', `/channels/${channel}/messages`, { flags: IS_VOICE, attachments: [about], ...more }, { ...voiceFile(clip), problem: NO_VOICE })).id);
  }

  private look(path: string): Promise<any> {
    return this.call('GET', path);
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown, file?: Parameters<typeof formWith>[2] & { problem: string }, again = true): Promise<any> {
    const form = file ? formWith({ payload_json: body }, 'files[0]', file) : body !== undefined ? { type: 'application/json', body: JSON.stringify(body) } : undefined;
    const lost = () => new MaybePosted('It is not clear whether Discord got it. Look in the channel.');
    let r: Response;
    try {
      r = await this.get(`${API}${path}`, {
        method,
        // Discord turns away programs that don't say what they are.
        headers: { authorization: `Bot ${this.token}`, 'user-agent': 'DiscordBot (Antiphon, 1)', ...(form && { 'content-type': form.type }) },
        ...(form && { body: form.body }),
        redirect: 'error',
        signal: AbortSignal.timeout(file ? 30_000 : 20_000),
      });
    } catch {
      throw method === 'POST' ? lost() : new Error('Discord can not be reached.');
    }
    const answer: any = await r.json().catch(() => undefined);
    if (r.status === 429) {
      // It was not done, so asking again does no harm.
      const wait = Number(answer?.retry_after);
      if (!again || !(wait <= MAX_WAIT_S)) throw new Error('Discord asks to wait a little. Try again in a minute.');
      await new Promise((r) => setTimeout(r, wait * 1000));
      return this.call(method, path, body, file, false);
    }
    if (method === 'POST' && (r.status >= 500 || (r.ok && !answer))) throw lost();
    if (r.status === 401) throw new Refused('Discord does not accept this token. Connect Discord again with a fresh one: under Bot, press Reset Token.', 401);
    if (file && [50013, 50173].includes(answer?.code)) throw new Refused(file.problem, r.status);
    if (!r.ok || !answer) throw new Refused(PROBLEMS[answer?.code] ?? `Discord answered: ${answer?.message ?? r.status}`, r.status);
    return answer;
  }
}

/** The first message was posted. */
function partly(err: unknown): never {
  throw err instanceof MaybePosted ? err : new MaybePosted(`Only a part of it was posted. ${(err as Error).message}`);
}

/** Who made the bot need not be in the server, and who wrote may have left. */
function goneAsNothing(err: unknown): undefined {
  if (err instanceof Refused && err.status === 404) return undefined;
  throw err;
}

function nameOf({ nick, user }: any): string {
  const name = String(nick || user.global_name || user.username);
  return name === user.username ? name : `${name} (${user.username})`;
}

const makersOf = (app: any): string[] => (app.team ? app.team.members.map((m: any) => m.user) : [app.owner]).flatMap((u: any) => (u?.id ? [String(u.id)] : []));
const isApp = (m: any): boolean => !!(m.author?.bot || m.webhook_id);
/** Nothing in it at all: the bot may not read what others write. */
const isBare = (m: any): boolean => !m.content?.trim() && !m.poll && !m.activity && !['attachments', 'embeds', 'sticker_items', 'message_snapshots', 'components'].some((k) => m[k]?.length);
const voiceOf = (m: any): any => (m.flags & IS_VOICE ? m.attachments?.[0] : undefined);
/** A voice message that was understood is its text. */
function fileOf(m: any, { text, spoken }: Reply): Pick<Message, 'text' | 'file' | 'spoken'> {
  const file = voiceOf(m) ? !(spoken && text) && 'a voice message' : m.attachments?.length && String(m.attachments[0].filename);
  return { text, ...(file && { file }), ...(spoken && { spoken }) };
}
const newest = (all: any[], isNew: (m: any) => boolean): string | undefined => (all.length && isNew(all[0]) ? String(all[0].id) : undefined);
/** The ids of Discord count the time since 2015, so this is the one for a moment. */
const idAt = (iso: string): string => String(BigInt(Date.parse(iso) - 1_420_070_400_000) << 22n);

/** Apps often put what they say in embeds, and a forwarded message is in a copy. */
function textOf(m: any): string {
  const { message } = m.message_snapshots?.[0] ?? {};
  return [m.content && readable(m), message?.content && readable(message), ...(m.embeds ?? []).filter(() => isApp(m)).flatMap((e: any) => [e.title, e.description])].filter(Boolean).join('\n');
}

/** Discord's own marks as plain text. */
function readable(m: any): string {
  const names = new Map<string, string>((m.mentions ?? []).map((u: any) => [String(u.id), String(u.global_name || u.username)]));
  return String(m.content)
    .replace(/<@!?(\d+)>/g, (_, id: string) => `@${names.get(id) ?? id}`)
    .replace(/<a?(:\w+:)\d+>/g, '$1');
}
