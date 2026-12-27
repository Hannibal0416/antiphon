import type { Clips } from '../voice/clips';
import { MaybePosted, MAX_TEXT, taggedBy, type Account, type Channel, type Message, type Messenger, type Person as Member, type ReadOptions, type Reply } from '@antiphon/shared/messengers/api';
import { hasWord, pictureFile, Spoken } from './spoken';

const PAGE = 200;
const MAX_PAGES = 5;
const MAX_MEMBERS = 100;
const AT_ONCE = 10;
/** Slack makes a copy of each recording that macOS can open, which takes a moment. */
const COPY_TRIES = 4;
const COPY_MS = 2000;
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

const NO_FILES =
  'The Slack app needs two more rights for voice messages and pictures. On api.slack.com/apps, open it, add files:read and files:write under OAuth & Permissions, Bot Token Scopes, and press Reinstall. If the bot token is a new one then, connect Slack again with it.';

/** Opens Slack's page for a new app, with only the rights that are needed: to read, and to post answers and questions, also as voice messages. */
export function newAppUrl(): string {
  const manifest = {
    display_information: {
      name: 'Antiphon Inbox',
      description: 'Brings messages of chosen channels to the Antiphon inbox, and posts the answers that its user approves and the questions of their workflows.',
    },
    features: { bot_user: { display_name: 'Antiphon Inbox', always_online: false } },
    oauth_config: { scopes: { bot: ['channels:history', 'channels:read', 'groups:history', 'groups:read', 'users:read', 'chat:write', 'files:read', 'files:write'] } },
    settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
  };
  return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(manifest))}`;
}

interface Person {
  name: string;
  /** Theirs alone, unlike the name. */
  handle: string;
  /** The workspace that they are a full member of. */
  team: string;
}

/** Slack's web API. Everything only reads, except `post` and `reply`. */
export class Slack implements Messenger {
  private readonly people = new Map<string, Person>();
  private me: { bot: string; team: string; url: string } | undefined;
  private readonly voice: Spoken | undefined;

  constructor(
    private readonly token: string,
    private readonly get: typeof fetch = fetch,
    clips?: Clips,
    log?: (text: string) => void,
    private readonly copyMs = COPY_MS,
  ) {
    this.voice = clips && new Spoken('Slack', clips, get, log);
  }

  /** Throws if the token isn't one that works. */
  static async signIn(token: string, get?: typeof fetch): Promise<Account> {
    if (!/^xoxb-[\w-]+$/.test(token)) throw new Error('that is not a bot token. Copy the one that starts with xoxb-, not xapp-.');
    const me = await new Slack(token, get).call('auth.test', {});
    return { token, team: String(me.team ?? 'Slack') };
  }

  /** The channels that the app is in. */
  async channels(): Promise<Channel[]> {
    const found: Channel[] = [];
    let cursor = '';
    do {
      const r = await this.call('users.conversations', { types: 'public_channel,private_channel', exclude_archived: 'true', limit: String(PAGE), cursor });
      for (const c of r.channels ?? []) found.push({ id: String(c.id), name: String(c.name) });
      cursor = r.response_metadata?.next_cursor ?? '';
    } while (cursor);
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  async read(channel: string, { from, cursor, word, latest = 0 }: ReadOptions): Promise<{ messages: Message[]; cursor?: string }> {
    const me = await this.whoAmI();
    const since = cursor ?? String(Date.parse(from) / 1000);
    const fresh = await this.messages(channel, since, MAX_PAGES);
    const isTheirs = (m: any) => KINDS.includes(m.subtype) && (!m.thread_ts || m.thread_ts === m.ts || m.subtype === 'thread_broadcast') && !(m.bot_id && m.bot_id === me.bot);
    const before = latest ? (await this.messages(channel, '', 1)).filter((m) => Number(m.ts) <= Number(since) && isTheirs(m)) : [];
    // Of the old voice messages only the last ones are listened to.
    const old = before.filter((m, i) => (voiceOf(m) ? i < latest : hasWord({ text: textOf(m) }, word))).slice(0, latest);
    const messages: Message[] = [];
    for (const m of [...fresh.filter(isTheirs), ...old].reverse()) {
      const it = await this.wordsOf(m, textOf(m));
      // One that could not be understood comes too, or it would be lost without a word.
      if (it.problem || hasWord(it, word)) messages.push(await this.message(me, channel, m, it));
    }
    return { messages, cursor: fresh[0]?.ts ?? cursor };
  }

  private async message({ team, url }: { team: string; url: string }, channel: string, m: any, { text, spoken }: Reply): Promise<Message> {
    const names = new Map<string, string>();
    for (const [, id] of text.matchAll(/<@(\w+)(?:\|[^>]*)?>/g)) names.set(id, (await this.person(id)).name);
    const author = m.user && !m.bot_id ? await this.person(m.user) : undefined;
    return {
      id: String(m.ts),
      thread: String(m.thread_ts ?? m.ts),
      text: spoken ? text : readable(text, names).slice(0, MAX_TEXT),
      // A voice message that was understood is its text.
      ...(m.files?.length && !(spoken && text) && { file: voiceOf(m) ? 'a voice message' : String(m.files[0].name ?? 'without a name') }),
      ...(spoken && { spoken }),
      author: author?.name ?? String(m.username ?? m.bot_profile?.name ?? 'an app'),
      ...(!author && { app: true }),
      trusted: !!team && author?.team === team,
      url: `${url}archives/${channel}/p${String(m.ts).replace('.', '')}`,
      ...(m.user && { authorId: String(m.user) }),
      at: new Date(Number(m.ts) * 1000).toISOString(),
    };
  }

  /** `text` is what was written, with Slack's own marks. Without one, it can be a voice message. */
  private async wordsOf(m: any, text: string): Promise<Reply> {
    const file = voiceOf(m);
    if (text.trim() || !file || !this.voice) return { text };
    return this.voice.listen(String(file.id), Number(file.duration_ms) / 1000, () => this.soundOf(String(file.id)), { authorization: `Bearer ${this.token}` });
  }

  /** Where a sound is that macOS can open. Browsers record another kind, of which Slack makes a copy. */
  private async soundOf(id: string): Promise<string> {
    for (let tried = 1; ; tried++) {
      const { file } = await this.call('files.info', { file: id }, { missing_scope: NO_FILES });
      const address = file?.aac ?? (/^audio\/(mp4|x-m4a|m4a|aac)$/.test(file?.mimetype) ? file.url_private : undefined);
      if (address) {
        // The token goes along, and an app can name any address for a file that Slack doesn't keep.
        if (file.is_external || new URL(address).origin !== 'https://files.slack.com') throw new Error('the voice message is not kept by Slack');
        return String(address);
      }
      if (tried === COPY_TRIES) throw new Error('Slack has not prepared the voice message yet');
      await new Promise((done) => setTimeout(done, this.copyMs));
    }
  }

  private async whoAmI(): Promise<NonNullable<Slack['me']>> {
    if (!this.me) {
      const r = await this.call('auth.test', {});
      this.me = { bot: String(r.bot_id ?? ''), team: String(r.team_id ?? ''), url: String(r.url ?? '') };
    }
    return this.me;
  }

  /** The latest first; `oldest` itself is left out. */
  private async messages(channel: string, oldest: string, pages: number): Promise<any[]> {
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

  private async person(id: string): Promise<Person> {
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
  async members(channel: string): Promise<Member[]> {
    const { members = [] } = await this.call('conversations.members', { channel, limit: String(MAX_MEMBERS) });
    const found: Member[] = [];
    for (let i = 0; i < members.length; i += AT_ONCE) {
      const ids: string[] = members.slice(i, i + AT_ONCE).map(String);
      const people = await Promise.all(ids.map((id) => this.person(id)));
      people.forEach((p, k) => p.team && found.push({ id: ids[k], name: p.name === p.handle ? p.name : `${p.name} (${p.handle})` }));
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** What this person wrote first in the thread after a message. Nothing that an app wrote for them. With `tag`, see `Messenger.replyBy`. */
  async replyBy(person: string, channel: string, thread: string, after: string, tag?: string, plain = false): Promise<Reply | undefined> {
    const theirs = (x: any) => x.user === person && !x.bot_id && !x.app_id && (!x.subtype || x.subtype === 'thread_broadcast' || x.subtype === 'file_share') && Number(x.ts) > Number(after);
    const r = await this.call('conversations.replies', { channel, ts: thread, oldest: after, limit: String(PAGE) });
    const m = (r.messages ?? []).find((x: any) => theirs(x) && (x.text?.trim() || (this.voice && voiceOf(x))));
    if (m)
      return this.wordsOf(
        m,
        readable(String(m.text ?? ''), new Map())
          .trim()
          .slice(0, MAX_TEXT),
      );
    if (!tag && !plain) return undefined;
    // In the channel itself: a message that started a thread of its own is still one there, an answer in another thread is not.
    for (const x of (await this.messages(channel, after, 1)).reverse()) {
      if (!theirs(x) || (x.thread_ts && x.thread_ts !== x.ts)) continue;
      const text = readable(String(x.text ?? ''), new Map()).trim();
      const found = tag && taggedBy(text, tag);
      if (found) return { text: found.text.slice(0, MAX_TEXT), tagged: found.tagged };
      if (plain && text && !text.startsWith('/')) return { text: text.slice(0, MAX_TEXT), plain: true };
    }
    return undefined;
  }

  /** The voice is uploaded first, which nobody sees yet: if that fails, nothing is posted, and the user can send only the text. */
  async reply(channel: string, thread: string, text: string, aloud = false): Promise<void> {
    const file = aloud ? await this.upload(text) : undefined;
    await this.send(channel, escaped(text), thread);
    if (!file) return;
    await this.share(file, channel, thread).catch((err: Error) => {
      throw new MaybePosted(`The text was posted, but maybe not the voice message. ${err.message}`);
    });
  }

  /**
   * Posts a text with Markdown, and says which message it is. `to` is notified, and nobody else. Slack doesn't say which
   * message a file is in, so a voice message comes after the text, in its thread. The question is asked also without it.
   */
  async post(channel: string, text: string, { thread, to, aloud }: { thread?: string; to?: string; aloud?: string } = {}): Promise<string> {
    const marked = escaped(text)
      .replace(/^#{1,6} +(.+)$/gm, (_, title: string) => `*${title.replace(/\*\*/g, '')}*`)
      .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '*$1*');
    const ts = await this.send(channel, `${to ? `<@${to}> ` : ''}${marked}`, thread);
    if (aloud && this.voice) {
      try {
        const file = await this.upload(aloud);
        if (file) await this.share(file, channel, thread ?? ts);
      } catch (err) {
        this.voice.failed(err);
      }
    }
    return ts;
  }

  /** The id of a file that nobody sees yet, and that Slack deletes if it isn't shared. */
  private async upload(text: string): Promise<string | undefined> {
    // This is the kind that Slack makes of its own recordings.
    const clip = await this.voice?.speak(text, 'm4a');
    return clip && this.load(clip.sound, 'voice.m4a', 'The voice message');
  }

  private async load(data: Uint8Array, filename: string, what: string): Promise<string> {
    const { upload_url, file_id } = await this.call('files.getUploadURLExternal', { filename, length: String(data.length) }, { missing_scope: NO_FILES });
    const r = await this.get(String(upload_url), {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(data),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    }).catch(() => undefined);
    if (!r?.ok) throw new Error(`${what} could not be sent to Slack.`);
    return String(file_id);
  }

  async postPicture(channel: string, file: string, text: string): Promise<void> {
    const id = await this.load(pictureFile(file).data, 'antiphon.jpg', 'The picture');
    await this.call(
      'files.completeUploadExternal',
      { files: JSON.stringify([{ id, title: 'Antiphon' }]), channel_id: channel, initial_comment: escaped(text) },
      { unreachable: 'It is not clear whether Slack got the picture. Look in the channel.', missing_scope: NO_FILES },
    );
  }

  private async share(file: string, channel: string, thread: string): Promise<void> {
    await this.call(
      'files.completeUploadExternal',
      { files: JSON.stringify([{ id: file, title: 'Voice message' }]), channel_id: channel, thread_ts: thread },
      { unreachable: 'It is not clear whether Slack got it. Look in the thread.', missing_scope: NO_FILES },
    );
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

/** A recording made in Slack, and not any other sound. */
const voiceOf = (m: any): any => m.files?.find((f: any) => f.subtype === 'slack_audio' || /^audio_message\b/.test(f.name));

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
