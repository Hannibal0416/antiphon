import type { Connector, Item, SlackChannel, SlackMember } from './api';
import type { Source } from './github';

const PAGE = 200;
const MAX_PAGES = 5;
const MAX_BACKLOG = 20;
const MAX_TEXT = 8000;
const MAX_TITLE = 100;
const MAX_MEMBERS = 100;
const AT_ONCE = 10;
/** Messages of people and of apps, such as alerts. The others say that someone joined, and the like. */
const KINDS = [undefined, 'bot_message', 'file_share', 'thread_broadcast'];

const PROBLEMS: Record<string, string> = {
  invalid_auth: 'Slack does not accept this token. Connect Slack again with a fresh copy of it.',
  token_revoked: 'The Slack app was removed. Connect Slack again.',
  token_expired: 'The Slack token has expired. Connect Slack again.',
  account_inactive: 'The Slack app was removed. Connect Slack again.',
  not_in_channel: 'The Slack app is not in this channel. Write /invite and its name there.',
  channel_not_found: 'The Slack app does not see this channel. Write /invite and its name there.',
  missing_scope: 'The Slack app may not read this. Create it again with the button here, which asks for what is needed.',
};

const MAY_NOT_POST =
  'The Slack app may only read so far. On api.slack.com/apps, open it, add chat:write under OAuth & Permissions, Bot Token Scopes, and press Reinstall. If the bot token is a new one then, connect Slack again with it.';

/** What is kept, in VS Code's secret storage. */
export interface SlackAccount {
  token: string;
  team: string;
  teamId?: string;
  /** Such as https://acme.slack.com/ */
  url: string;
}

/** Opens Slack's page for a new app, with only the rights that are needed: to read, and to post answers and questions. */
export function newAppUrl(): string {
  const manifest = {
    display_information: { name: 'Antiphon Inbox', description: 'Brings messages of chosen channels to the Antiphon inbox, and posts the answers that its user approves and the questions of their workflows.' },
    features: { bot_user: { display_name: 'Antiphon Inbox', always_online: false } },
    oauth_config: { scopes: { bot: ['channels:history', 'channels:read', 'groups:history', 'groups:read', 'users:read', 'chat:write'] } },
    settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
  };
  return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(manifest))}`;
}

/** It may have been posted, so it must not be tried again by itself. */
export class MaybePosted extends Error {}

interface Person {
  name: string;
  /** Theirs alone, unlike the name. */
  handle: string;
  /** The workspace that they are a full member of. */
  team: string;
}

/** Slack's web API. Everything only reads, except `post` and `reply`. */
export class Slack {
  private readonly people = new Map<string, Person>();

  constructor(
    private readonly token: string,
    private readonly get: typeof fetch = fetch,
  ) {}

  /** Throws if the token isn't one that works. */
  static async signIn(token: string, get?: typeof fetch): Promise<SlackAccount> {
    if (!/^xoxb-[\w-]+$/.test(token)) throw new Error('that is not a bot token. Copy the one that starts with xoxb-, not xapp-.');
    const me = await new Slack(token, get).call('auth.test', {});
    return { token, team: String(me.team ?? 'Slack'), teamId: String(me.team_id ?? ''), url: String(me.url ?? '') };
  }

  /** The channels that the app is in. */
  async channels(): Promise<SlackChannel[]> {
    const found: SlackChannel[] = [];
    let cursor = '';
    do {
      const r = await this.call('users.conversations', { types: 'public_channel,private_channel', exclude_archived: 'true', limit: String(PAGE), cursor });
      for (const c of r.channels ?? []) found.push({ id: String(c.id), name: String(c.name) });
      cursor = r.response_metadata?.next_cursor ?? '';
    } while (cursor);
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The latest first; `oldest` itself is left out. */
  async messages(channel: string, oldest: string, pages: number): Promise<any[]> {
    const found: any[] = [];
    let cursor = '';
    for (let page = 0; page < pages; page++) {
      const r = await this.call('conversations.history', { channel, oldest, limit: String(PAGE), cursor });
      found.push(...(r.messages ?? []));
      cursor = r.response_metadata?.next_cursor ?? '';
      if (!cursor) break;
    }
    return found;
  }

  async person(id: string): Promise<Person> {
    const known = this.people.get(id);
    if (known) return known;
    const r = await this.call('users.info', { user: id }).catch(() => undefined);
    const u = r?.user;
    const person: Person = {
      name: String(u?.profile?.display_name || u?.real_name || u?.name || id),
      handle: String(u?.name ?? id),
      // Guests, apps and people of other companies in a shared channel have none.
      team: u && !u.is_bot && !u.is_restricted && !u.is_ultra_restricted && !u.is_stranger ? String(u.team_id ?? '') : '',
    };
    if (r) this.people.set(id, person);
    return person;
  }

  /** People of the workspace who are in the channel, without guests and apps. Only the first of a big one. */
  async members(channel: string): Promise<SlackMember[]> {
    const { members = [] } = await this.call('conversations.members', { channel, limit: String(MAX_MEMBERS) });
    const found: SlackMember[] = [];
    for (let i = 0; i < members.length; i += AT_ONCE) {
      const ids: string[] = members.slice(i, i + AT_ONCE).map(String);
      const people = await Promise.all(ids.map((id) => this.person(id)));
      people.forEach((p, k) => p.team && found.push({ id: ids[k], name: p.name === p.handle ? p.name : `${p.name} (${p.handle})` }));
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** What this person wrote first in the thread after a message. Nothing that an app wrote for them. */
  async replyBy(person: string, channel: string, thread: string, after: string): Promise<string | undefined> {
    const r = await this.call('conversations.replies', { channel, ts: thread, oldest: after, limit: String(PAGE) });
    const m = (r.messages ?? []).find((x: any) => x.user === person && !x.bot_id && !x.app_id && (!x.subtype || x.subtype === 'thread_broadcast') && Number(x.ts) > Number(after) && x.text?.trim());
    return m && readable(String(m.text), new Map()).trim().slice(0, MAX_TEXT);
  }

  /** Posts in the thread of a message, exactly this text. */
  async reply(channel: string, thread: string, text: string): Promise<void> {
    await this.send(channel, escaped(text), thread);
  }

  /** Posts a text with Markdown, and says which message it is. `to` is notified, and nobody else. */
  async post(channel: string, text: string, { thread, to }: { thread?: string; to?: string } = {}): Promise<string> {
    const marked = escaped(text).replace(/^#{1,6} +(.+)$/gm, (_, title: string) => `*${title.replace(/\*\*/g, '')}*`).replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '*$1*');
    return this.send(channel, `${to ? `<@${to}> ` : ''}${marked}`, thread);
  }

  private async send(channel: string, text: string, thread = ''): Promise<string> {
    // Reading first shows whether Slack can be reached, and which way: a post must not be tried twice.
    await this.call('auth.test', {});
    const lost = 'It is not clear whether Slack got it. Look in the thread before you send it again.';
    const sent = await this.call('chat.postMessage', { channel, thread_ts: thread, text, unfurl_links: 'false', unfurl_media: 'false' }, { unreachable: lost, missing_scope: MAY_NOT_POST });
    return String(sent.ts ?? '');
  }

  private async call(method: string, params: Record<string, string>, problems: Record<string, string> = {}): Promise<any> {
    const body = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
    let r: Response;
    try {
      r = await this.get(`https://slack.com/api/${method}`, { method: 'POST', headers: { authorization: `Bearer ${this.token}` }, body, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    } catch {
      throw problems.unreachable ? new MaybePosted(problems.unreachable) : new Error('Slack can not be reached.');
    }
    if (r.status === 429) throw new Error(problems.unreachable ? 'Slack asks to wait a little. Send it again in a minute.' : 'Slack asks to wait a little. The next check tries again.');
    const answer: any = await r.json().catch(() => undefined);
    if (!answer && problems.unreachable) throw new MaybePosted(problems.unreachable);
    if (!answer?.ok) throw new Error(problems[answer?.error] ?? PROBLEMS[answer?.error] ?? `Slack answered: ${answer?.error ?? r.status}`);
    return answer;
  }
}

/** New messages of a channel. Answers in threads are not items of their own. */
export class SlackSource implements Source<'slack'> {
  private slack: { token: string; api: Slack } | undefined;

  constructor(
    private readonly account: () => Promise<SlackAccount | undefined>,
    private readonly get?: typeof fetch,
  ) {}

  async check(c: Extract<Connector, { kind: 'slack' }>): Promise<{ items: Item[]; cursor?: string }> {
    const account = await this.account();
    if (!account) throw new Error('Slack is not connected. Connect it on the Connectors page.');
    if (this.slack?.token !== account.token) this.slack = { token: account.token, api: new Slack(account.token, this.get) };
    const { api } = this.slack;
    const since = c.cursor ?? String(Date.parse(c.from) / 1000);
    const fresh = await api.messages(c.channel, since, MAX_PAGES);
    const wanted = (m: any) =>
      KINDS.includes(m.subtype) && (!m.thread_ts || m.thread_ts === m.ts || m.subtype === 'thread_broadcast') && textOf(m).toLowerCase().includes(c.word.toLowerCase());
    const old = c.backlog ? (await api.messages(c.channel, '', 1)).filter((m) => Number(m.ts) <= Number(since) && wanted(m)).slice(0, MAX_BACKLOG) : [];
    const items: Item[] = [];
    for (const m of [...fresh.filter(wanted), ...old].reverse()) items.push(await this.item(api, account, c, m));
    return { items, cursor: fresh[0]?.ts ?? c.cursor };
  }

  private async item(api: Slack, { url, teamId }: SlackAccount, c: { channel: string; name: string }, m: any): Promise<Item> {
    const names = new Map<string, string>();
    for (const [, id] of textOf(m).matchAll(/<@(\w+)(?:\|[^>]*)?>/g)) names.set(id, (await api.person(id)).name);
    const author = m.user && !m.bot_id ? await api.person(m.user) : undefined;
    const text = readable(textOf(m), names).slice(0, MAX_TEXT);
    const first = text.split('\n').find((l) => l.trim())?.trim() ?? (m.files?.length ? `File: ${m.files[0].name ?? 'without a name'}` : '');
    return {
      kind: 'slack',
      key: `${c.channel} ${m.ts}`,
      thread: String(m.thread_ts ?? m.ts),
      ...(!author && { app: true }),
      what: `message in #${c.name}`,
      url: `${url}archives/${c.channel}/p${String(m.ts).replace('.', '')}`,
      title: first.length > MAX_TITLE ? `${first.slice(0, MAX_TITLE - 1)}…` : first,
      text,
      author: author?.name ?? String(m.username ?? m.bot_profile?.name ?? 'an app'),
      trusted: !!teamId && author?.team === teamId,
      at: new Date(Number(m.ts) * 1000).toISOString(),
    };
  }
}

/** Where a message is, for an answer to it. */
export function placeOf({ key, thread }: Item): { channel: string; thread: string } {
  const [channel, ts] = key.split(' ');
  return { channel, thread: thread ?? ts };
}

/** Otherwise something like <!channel> would call everyone. */
const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Apps often put what they say in attachments. */
const textOf = (m: any): string => [m.text, ...(m.attachments ?? []).map((a: any) => a.text || a.fallback)].filter(Boolean).join('\n');

/** Slack's own marks as plain text. */
function readable(text: string, names: Map<string, string>): string {
  return text
    .replace(/<@(\w+)(?:\|[^>]*)?>/g, (_, id: string) => `@${names.get(id) ?? id}`)
    .replace(/<#\w+\|([^>]*)>/g, '#$1')
    .replace(/<!(?:subteam\^\w+\|)?@?([^>|^]+)(?:[|^][^>]*)?>/g, '@$1')
    .replace(/<([^>|]+)\|([^>]+)>/g, (_, url: string, label: string) => (label === url ? url : `${label} (${url})`))
    .replace(/<([^>|]+)>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
