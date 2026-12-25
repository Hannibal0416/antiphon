import { MaybePosted, partsOf, type Account, type Channel, type Messenger, type Person } from './api';

export const NEW_APP = 'https://discord.com/developers/applications';
const API = 'https://discord.com/api/v10';
const MAX_TEXT = 8000;
/** Discord takes no more in one message. */
const MAX_POST = 2000;
const MAX_SERVERS = 20;
const MAX_PEOPLE = 40;
const AT_ONCE = 5;
const PAGE = 100;
const MAX_WAIT_S = 5;
/** The channel list shows a thread for so long after its last message. A later question opens it again. */
const WEEK_MINUTES = 10_080;
const TEXT_CHANNEL = 0;
/** What people write: a message, or an answer to one. */
const KINDS = [0, 19];
const NO_PREVIEWS = 1 << 2;
/** The bot may read what others write. The second one is for bots that few servers use. */
const READS_TEXT = (1n << 18n) | (1n << 19n);
/** View Channel, Send Messages, Read Message History, Create Public Threads, Send Messages in Threads. */
const RIGHTS = (1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 35n) | (1n << 38n);

const SWITCH_ON = 'On discord.com/developers/applications, open your app, then Bot, switch on Message Content Intent and save.';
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
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Discord's web API, as a bot. Only `post` changes something. */
export class Discord implements Messenger {
  constructor(
    private readonly token: string,
    private readonly get: typeof fetch = fetch,
  ) {}

  /** Throws if the token isn't one that works, or if the bot could not read a reply. */
  static async signIn(token: string, get?: typeof fetch): Promise<DiscordAccount> {
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new Error('that is not a bot token. It is under Bot, Reset Token, not under General Information or OAuth2.');
    const app = await new Discord(token, get).read('/applications/@me');
    // Without it, every reply arrives without its text.
    if (!(BigInt(app.flags_new ?? app.flags ?? 0) & READS_TEXT)) throw new Error(`the bot can not read replies yet. ${SWITCH_ON} Then connect again.`);
    return { token, team: String(app.name ?? 'Discord'), app: String(app.id) };
  }

  async channels(): Promise<Channel[]> {
    const servers: any[] = (await this.read('/users/@me/guilds')).slice(0, MAX_SERVERS);
    const found: Channel[] = [];
    // Discord leaves out what the bot can not see.
    for (const s of servers) {
      for (const c of await this.read(`/guilds/${s.id}/channels`)) {
        if (c.type === TEXT_CHANNEL) found.push({ id: String(c.id), name: servers.length > 1 ? `${c.name} (${s.name})` : String(c.name) });
      }
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Who made the bot, who owns the server, and who wrote in the channel lately: the user is one of them.
   * A list of all members would need another right that Discord asks to be careful with.
   */
  async members(channel: string): Promise<Person[]> {
    const { guild_id: server } = await this.read(`/channels/${channel}`);
    if (!server) return [];
    const [app, { owner_id }, recent] = await Promise.all([this.read('/applications/@me'), this.read(`/guilds/${server}`), this.read(`/channels/${channel}/messages?limit=${PAGE}`)]);
    const makers: any[] = app.team ? app.team.members.map((m: any) => m.user) : [app.owner];
    const writers = recent.filter((m: any) => !m.author?.bot && !m.webhook_id && KINDS.includes(m.type)).map((m: any) => m.author);
    const ids = [...new Set<string>([...makers.map((u) => u?.id), owner_id, ...writers.map((u: any) => u.id)].filter(Boolean).map(String))].slice(0, MAX_PEOPLE);
    const found: Person[] = [];
    for (let i = 0; i < ids.length; i += AT_ONCE) {
      const people = await Promise.all(ids.slice(i, i + AT_ONCE).map((id) => this.read(`/guilds/${server}/members/${id}`).catch(goneAsNothing)));
      for (const p of people) if (p) found.push({ id: String(p.user.id), name: nameOf(p) });
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  async replyBy(person: string, _channel: string, thread: string, after: string): Promise<string | undefined> {
    const all: any[] = await this.read(`/channels/${thread}/messages?after=${after}&limit=${PAGE}`);
    const theirs = all.reverse().filter((m) => String(m.author?.id) === person && !m.author.bot && !m.webhook_id && KINDS.includes(m.type));
    const m = theirs.find((x) => x.content?.trim());
    if (m) return readable(m).trim().slice(0, MAX_TEXT);
    // The right to read was taken away since: they answered, and it looks as if they said nothing.
    if (theirs.some((x) => !x.attachments?.length && !x.sticker_items?.length && !x.message_snapshots?.length)) throw new Error(`Your reply on Discord arrives without its text. ${SWITCH_ON}`);
    return undefined;
  }

  /** The first one opens the thread, which gets the id of the message. */
  async post(channel: string, text: string, { thread, to }: { thread?: string; to?: string } = {}): Promise<string> {
    // Reading first shows whether Discord can be reached, and which way: a post must not be tried twice.
    await this.read('/users/@me');
    let first = '';
    for (const part of partsOf(`${to ? `<@${to}> ` : ''}${text}`, MAX_POST)) {
      try {
        const sent = await this.call('POST', `/channels/${thread ?? channel}/messages`, { content: part, flags: NO_PREVIEWS, allowed_mentions: { parse: [], users: to ? [to] : [] } });
        first ||= String(sent.id);
        if (!thread) {
          await this.call('POST', `/channels/${channel}/messages/${sent.id}/threads`, { name: text.split('\n')[0].trim().slice(0, 100) || 'Antiphon', auto_archive_duration: WEEK_MINUTES });
          thread = first;
        }
      } catch (err) {
        throw first && !(err instanceof MaybePosted) ? new MaybePosted(`Only a part of it was posted. ${(err as Error).message}`) : err;
      }
    }
    return first;
  }

  private read(path: string): Promise<any> {
    return this.call('GET', path);
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown, again = true): Promise<any> {
    const lost = () => new MaybePosted('It is not clear whether Discord got it. Look in the channel.');
    let r: Response;
    try {
      r = await this.get(`${API}${path}`, {
        method,
        // Discord turns away programs that don't say what they are.
        headers: { authorization: `Bot ${this.token}`, 'user-agent': 'DiscordBot (Antiphon, 1)', ...(body !== undefined && { 'content-type': 'application/json' }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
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
      return this.call(method, path, body, false);
    }
    if (method === 'POST' && (r.status >= 500 || (r.ok && !answer))) throw lost();
    if (r.status === 401) throw new Refused('Discord does not accept this token. Connect Discord again with a fresh one: under Bot, press Reset Token.', 401);
    if (!r.ok || !answer) throw new Refused(PROBLEMS[answer?.code] ?? `Discord answered: ${answer?.message ?? r.status}`, r.status);
    return answer;
  }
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

/** Discord's own marks as plain text. */
function readable(m: any): string {
  const names = new Map<string, string>((m.mentions ?? []).map((u: any) => [String(u.id), String(u.global_name || u.username)]));
  return String(m.content)
    .replace(/<@!?(\d+)>/g, (_, id: string) => `@${names.get(id) ?? id}`)
    .replace(/<a?(:\w+:)\d+>/g, '$1');
}
