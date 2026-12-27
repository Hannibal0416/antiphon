import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import type { HubContext } from '@antiphon/core/hub/context';
import { MaybePosted, partsOf, taggedBy } from '@antiphon/shared/messengers/api';
import { Discord, inviteUrl } from '@antiphon/core/messengers/discord';
import { DiscordSignIn } from '@antiphon/core/messengers/discordSignIn';
import { messengersHandlers } from '@antiphon/core/messengers/handlers';
import type { Clip } from '@antiphon/core/voice/clips';
import { isDiscordPost, isSlackPost, isTelegramPost, reachFetch } from '@antiphon/core/messengers/reach';
import { TakenUpdates } from '@antiphon/core/messengers/taken';
import { Slack } from '@antiphon/core/messengers/slack';
import { Telegram } from '@antiphon/core/messengers/telegram';
import { TelegramSignIn } from '@antiphon/core/messengers/telegramSignIn';
import { allPlaces, ASK_PLACES, cleanPlace } from '@antiphon/core/workflows/askPlaces';
import { openHub } from '../helpers/hub';

interface Asked {
  method: string;
  path: string;
  body: any;
}
type Answer = (a: Asked) => unknown;
const failing = (status: number, body: unknown) => ({ status, body });

/** A web API that answers by "GET /path", or by the end of the path. */
function web(base: string, answers: Record<string, unknown>) {
  const asked: Asked[] = [];
  const get = (async (url: string, o: any) => {
    // A form is read by the rules of the web, and not by ours.
    const form = o.body instanceof Uint8Array && (await new Response(o.body, { headers: o.headers }).formData());
    const a = { method: o.method, path: url.replace(base, ''), body: form ? Object.fromEntries(form) : o.body && JSON.parse(o.body) };
    asked.push(a);
    const found = answers[`${a.method} ${a.path}`] ?? answers[a.path];
    const answer: any = typeof found === 'function' ? (found as Answer)(a) : found;
    if (answer instanceof Error) throw answer;
    if (answer === undefined) throw new Error(`the test has no answer for ${a.method} ${a.path}`);
    return new Response(JSON.stringify(answer.status ? answer.body : answer), { status: answer.status ?? 200 });
  }) as typeof fetch;
  return { asked, get, posts: () => asked.filter((a) => a.method === 'POST') };
}

const TOKEN = 'MTIz.GabcDe.x-secret_y';
const APP = { id: '900', name: 'Antiphon', flags: 1 << 19, owner: { id: '11' } };
const discord = (answers: Record<string, unknown>) => web('https://discord.com/api/v10', { '/users/@me': { id: '900' }, '/applications/@me': APP, ...answers });
const said = (id: string, author: string, content: string, more = {}) => ({ id, type: 0, author: { id: author }, content, attachments: [], ...more });

const SOUND = Uint8Array.from({ length: 256 }, (_, i) => i);
const CLIP: Clip = { sound: SOUND, seconds: 2.4, shape: Uint8Array.of(0, 255) };
/** Speaks and hears without a sound. */
function fakeClips() {
  const c = { spoken: [] as string[], heard: 0, says: 'Two.' as string | Error, sound: CLIP as Clip | undefined | Error };
  const or = <T>(x: T | Error): T => {
    if (x instanceof Error) throw x;
    return x;
  };
  return Object.assign(c, { speak: async (text: string) => (c.spoken.push(text), or(c.sound)), hear: async (sound: Uint8Array) => (c.heard++, assert.deepEqual(sound, SOUND), or(c.says)) });
}

test('Discord: a bot that could not read replies is not connected, and a link asks for few rights', async () => {
  assert.deepEqual(await Discord.signIn(TOKEN, discord({}).get), { token: TOKEN, team: 'Antiphon', app: '900' });
  await assert.rejects(Discord.signIn(TOKEN, discord({ '/applications/@me': { ...APP, flags: 1 << 15 } }).get), /can not read replies yet.*Message Content Intent/);
  assert.ok(await Discord.signIn(TOKEN, discord({ '/applications/@me': { ...APP, flags: 0, flags_new: String(1 << 18) } }).get));
  await assert.rejects(Discord.signIn('a-client-secret', discord({}).get), /not a bot token/);
  const bad = discord({ '/applications/@me': failing(401, { message: '401: Unauthorized', code: 0 }) });
  await assert.rejects(Discord.signIn(TOKEN, bad.get), (e: Error) => /Connect Discord again/.test(e.message) && !e.message.includes('secret'));
  const rights = BigInt(new URL(inviteUrl('900')).searchParams.get('permissions')!);
  assert.deepEqual(
    [3n, 5n, 10n, 11n, 13n, 15n, 16n, 17n, 35n, 38n, 46n].filter((bit) => rights & (1n << bit)),
    [10n, 11n, 15n, 16n, 35n, 38n, 46n],
  );
});

test('Discord: lists text channels, and who made the bot, owns the server or wrote lately', async () => {
  const member = (id: string, more = {}) => ({ user: { id, username: `u${id}`, global_name: `Name ${id}` }, ...more });
  const { get, asked } = discord({
    '/users/@me/guilds': [
      { id: '1', name: 'Home' },
      { id: '2', name: 'Work' },
    ],
    '/guilds/1/channels': [
      { id: '101', type: 0, name: 'general' },
      { id: '102', type: 2, name: 'voice' },
    ],
    '/guilds/2/channels': [{ id: '201', type: 0, name: 'builds' }],
    '/channels/201': { id: '201', guild_id: '2' },
    '/guilds/2': { id: '2', owner_id: '12' },
    '/channels/201/messages?limit=100': [said('1', '13', 'Hi'), said('2', '14', 'Bye'), said('3', '900', 'x', { author: { id: '900', bot: true } }), said('4', '15', 'x', { webhook_id: '5' })],
    '/guilds/2/members/11': failing(404, { code: 10007, message: 'Unknown Member' }),
    '/guilds/2/members/12': member('12'),
    '/guilds/2/members/13': member('13', { nick: 'Kim' }),
    '/guilds/2/members/14': { user: { id: '14', username: 'lee' } },
  });
  const api = new Discord(TOKEN, get);
  assert.deepEqual(await api.channels(), [
    { id: '201', name: 'builds (Work)' },
    { id: '101', name: 'general (Home)' },
  ]);
  assert.deepEqual(await api.members('201'), [
    { id: '13', name: 'Kim (u13)' },
    { id: '14', name: 'lee' },
    { id: '12', name: 'Name 12 (u12)' },
  ]);
  assert.ok(asked.every((a) => a.method === 'GET'));
});

test('Discord: a question notifies one person and opens a thread, and long ones go in parts', async () => {
  let n = 500;
  const { get, posts } = discord({ '/channels/201/messages': () => ({ id: String(++n) }), '/channels/501/messages': () => ({ id: String(++n) }), '/channels/201/messages/501/threads': { id: '501' } });
  const api = new Discord(TOKEN, get);
  const long = `/build: Add a login\n\n${'word '.repeat(500)}\n1. Go on @everyone`;
  assert.equal(await api.post('201', long, { to: '13' }), '501');
  assert.deepEqual(
    posts().map((p) => p.path),
    ['/channels/201/messages', '/channels/201/messages/501/threads', '/channels/501/messages'],
  );
  const [first, thread, rest] = posts().map((p) => p.body);
  assert.match(first.content, /^<@13> \/build: Add a login\n/);
  assert.ok(first.content.length <= 2000 && rest.content.endsWith('1. Go on @everyone'));
  assert.deepEqual([first.allowed_mentions, thread.name], [{ parse: [], users: ['13'] }, '/build: Add a login'], '@everyone calls nobody');
  assert.equal(await api.post('201', 'Got it.', { thread: '501' }), '503');
  assert.deepEqual(posts().at(-1)!.body.allowed_mentions, { parse: [], users: [] });
  assert.deepEqual(partsOf('ab '.repeat(5), 8), ['ab ab', 'ab ab', 'ab ']);
});

test('Discord: only what this person wrote after the question counts', async () => {
  let all: unknown[] = [];
  const { get } = discord({ '/channels/501/messages?after=501&limit=100': () => [...all].reverse() });
  const reply = () => new Discord(TOKEN, get).replyBy('13', '201', '501', '501');
  all = [said('502', '14', 'not theirs'), said('503', '13', 'joined', { type: 7 }), said('504', '13', 'a bot', { author: { id: '13', bot: true } }), said('505', '13', '', { attachments: [{}] })];
  assert.equal(await reply(), undefined);
  all.push(said('506', '13', ' yes <@14> <:ok:77>', { type: 19, mentions: [{ id: '14', username: 'lee' }] }), said('507', '13', 'later'));
  assert.deepEqual(await reply(), { text: 'yes @lee :ok:' });
  all = [said('506', '13', '')];
  await assert.rejects(reply(), /without its text.*Message Content Intent/);
});

test('Discord: what may have been posted is not posted twice, and a short wait is waited for', async () => {
  const post = (answer: unknown, more = {}) => {
    const w = discord({ '/channels/201/messages': answer, '/channels/201/messages/1/threads': { id: '1' }, ...more });
    return { ...w, done: new Discord(TOKEN, w.get).post('201', 'Hi') };
  };
  await assert.rejects(post(new Error('gone')).done, MaybePosted);
  await assert.rejects(post(failing(502, {})).done, MaybePosted);
  const forbidden = post(failing(403, { code: 50013, message: 'Missing Permissions' }));
  await assert.rejects(forbidden.done, (e: Error) => !(e instanceof MaybePosted) && /Create Public Threads/.test(e.message));
  await assert.rejects(post({ id: '1' }, { '/channels/201/messages/1/threads': failing(403, { code: 50013 }) }).done, (e: Error) => e instanceof MaybePosted && /Only a part/.test(e.message));
  let times = 0;
  assert.equal(await post(() => (times++ ? { id: '1' } : failing(429, { retry_after: 0.01 }))).done, '1');
  await assert.rejects(post(failing(429, { retry_after: 60 })).done, /wait a little/);
  await assert.rejects(new Discord(TOKEN, discord({ '/users/@me': new Error('offline') }).get).post('201', 'Hi'), (e: Error) => !(e instanceof MaybePosted) && /can not be reached/.test(e.message));
});

const FROM = '2026-01-01T00:00:00Z';
const idAt = (s: number) => String(BigInt(Date.parse(FROM) + s * 1000 - 1_420_070_400_000) << 22n);
const VIEW = 1 << 10;
const GUILD = {
  id: '2',
  owner_id: '12',
  features: [],
  roles: [
    { id: '2', permissions: String(VIEW) },
    { id: '7', permissions: String(1 << 5) },
  ],
};
/** A message at so many seconds after the connector was made. */
const at = (s: number, author: string, content: string, more: any = {}) =>
  said(idAt(s), author, content, { timestamp: new Date(Date.parse(FROM) + s * 1000).toISOString(), ...more, author: { id: author, username: `u${author}`, ...more.author } });

test('Discord: new messages come in the oldest first, without its own, and only what is new next time', async () => {
  const all = [
    at(50, '13', 'Bug: <@14> saw it', { mentions: [{ id: '14', username: 'lee' }] }),
    at(40, '900', 'a question of a workflow', { author: { bot: true } }),
    at(30, '77', '', { webhook_id: '1', embeds: [{ title: 'Alert', description: 'a bug at night' }] }),
    at(20, '13', '', { attachments: [{ filename: 'a.png' }] }),
    at(10, '13', 'joined', { type: 7 }),
    at(-5, '13', 'old bug'),
    at(-9, '13', 'older'),
  ];
  const { get, asked } = discord({
    '/channels/201/messages?limit=100': () => all,
    '/channels/201': { id: '201', guild_id: '2' },
    '/guilds/2': GUILD,
    '/guilds/2/members/13': { user: { id: '13' }, roles: [] },
  });
  const api = new Discord(TOKEN, get);
  const { messages, cursor } = await api.read('201', { from: FROM, word: '' });
  assert.deepEqual(
    messages.map((m) => [m.author, m.text, m.file, !!m.app, m.trusted]),
    [
      ['u13', '', 'a.png', false, false],
      ['u77', 'Alert\na bug at night', undefined, true, false],
      ['u13', 'Bug: @lee saw it', undefined, false, false],
    ],
  );
  assert.deepEqual([messages[2].url, messages[2].at, cursor], [`https://discord.com/channels/2/201/${idAt(50)}`, '2026-01-01T00:00:50.000Z', idAt(50)]);
  assert.deepEqual(
    (await api.read('201', { from: FROM, word: 'BUG', latest: 20 })).messages.map((m) => m.text),
    ['old bug', 'Alert\na bug at night', 'Bug: @lee saw it'],
  );
  asked.splice(0);
  assert.deepEqual(await api.read('201', { from: FROM, word: '', cursor }), { messages: [], cursor });
  assert.equal(asked.length, 1, 'a look without news asks for nothing else');
  all.unshift(at(60, '13', ''));
  await assert.rejects(api.read('201', { from: FROM, word: '', cursor }), /without their text.*Message Content Intent/);
  all.unshift(at(70, '13', 'Hi'));
  assert.equal((await api.read('201', { from: FROM, word: '', cursor })).messages.at(-1)!.text, 'Hi', 'one odd message stops nothing');
});

test('Discord: the team is who manages the server, and everybody only in a private channel', async () => {
  const messages = [at(9, '11', 'made the bot'), at(8, '12', 'owns it'), at(7, '13', 'manages'), at(6, '14', 'anyone'), at(5, '15', 'left')];
  const trusted = async (place: object, server: object) => {
    const { get } = discord({
      '/channels/201/messages?limit=100': messages,
      '/channels/201': { id: '201', guild_id: '2', ...place },
      '/guilds/2': { ...GUILD, ...server },
      '/guilds/2/members/13': { user: { id: '13' }, roles: ['7'] },
      '/guilds/2/members/14': { user: { id: '14' }, roles: [] },
      '/guilds/2/members/15': failing(404, { code: 10007 }),
    });
    return (await new Discord(TOKEN, get).read('201', { from: FROM, word: '' })).messages.filter((m) => m.trusted).map((m) => m.author);
  };
  const hidden = { permission_overwrites: [{ id: '2', type: 0, deny: String(VIEW), allow: '0' }] };
  assert.deepEqual(await trusted({}, {}), ['u13', 'u12', 'u11']);
  assert.equal((await trusted(hidden, {})).length, 5);
  assert.equal((await trusted({}, { roles: [{ id: '2', permissions: '0' }] })).length, 5);
  assert.equal((await trusted(hidden, { roles: [{ id: '2', permissions: String(1 << 3) }] })).length, 2, 'nothing is hidden from administrators');
  assert.deepEqual(await trusted(hidden, { features: ['COMMUNITY'] }), ['u13', 'u12', 'u11'], 'there anyone may get in');
});

test('Discord and Telegram: an answer belongs to its message, is sent as it is, and calls nobody else', async () => {
  const w = discord({ '/channels/201/messages': { id: '9' } });
  await new Discord(TOKEN, w.get).reply('201', '5', `@everyone **a**${' word'.repeat(500)}`);
  const [first, second] = w.posts().map((p) => p.body);
  assert.deepEqual(
    [first.message_reference, first.allowed_mentions],
    [
      { message_id: '5', fail_if_not_exists: false },
      { parse: [], replied_user: true },
    ],
  );
  assert.deepEqual([second.message_reference, second.allowed_mentions.replied_user], [undefined, false]);
  assert.match(first.content, /^@everyone \*\*a\*\*/);
  let sent = 0;
  const broken = discord({ '/channels/201/messages': () => (sent++ ? failing(403, { code: 50013 }) : { id: '9' }) });
  await assert.rejects(new Discord(TOKEN, broken.get).reply('201', '5', 'word '.repeat(500)), (e: Error) => e instanceof MaybePosted && /Only a part/.test(e.message));

  const t = telegram({ sendMessage: { message_id: 6 } });
  await new Telegram(BOT, t.get).reply('-77', '5', '<b>a & b</b>');
  const { text, parse_mode, reply_parameters, reply_markup } = t.posts().at(-1)!.body;
  assert.deepEqual([text, parse_mode, reply_parameters.message_id, reply_markup], ['<b>a & b</b>', undefined, 5, undefined]);
});

test('Discord: a question comes as text that mentions, and then as a voice message in its thread', async () => {
  let n = 500;
  let voice: unknown;
  const w = discord({
    '/channels/201/messages': () => ({ id: String(++n) }),
    '/channels/501/messages': (a: Asked) => (a.body.payload_json && voice) || { id: String(++n) },
    '/channels/201/messages/501/threads': { id: '501' },
  });
  const clips = fakeClips();
  const log: string[] = [];
  const api = new Discord(TOKEN, w.get, clips, (text) => log.push(text));
  assert.equal(await api.post('201', 'Go on?', { to: '13', aloud: 'Go on aloud?' }), '501', 'every reply after the text counts');
  assert.deepEqual(
    w.posts().map((p) => p.path),
    ['/channels/201/messages', '/channels/201/messages/501/threads', '/channels/501/messages'],
  );
  const { payload_json, 'files[0]': file, ...rest } = w.posts().at(-1)!.body;
  assert.deepEqual([rest, JSON.parse(payload_json)], [{}, { flags: 8192, attachments: [{ id: 0, filename: 'voice.ogg', duration_secs: 2.4, waveform: 'AP8=' }] }]);
  assert.deepEqual([clips.spoken, file.type, new Uint8Array(await file.arrayBuffer())], [['Go on aloud?'], 'audio/ogg', SOUND]);
  // The question is there already, so it goes on without a voice.
  for (const x of [failing(403, { code: 50013 }), new Error('gone')]) {
    voice = x;
    assert.ok(await api.post('201', 'And now?', { thread: '501', aloud: 'And now?' }));
  }
  assert.match(log[0], /without a voice: .*Attach Files and Send Voice Messages/);
  assert.equal(log.length, 2);
});

test('Discord: an answer with a voice is not sent without one, as the user chose it', async () => {
  let answer: unknown = { id: '9' };
  const w = discord({ '/channels/201/messages': () => answer });
  const clips = fakeClips();
  const api = new Discord(TOKEN, w.get, clips);
  await api.reply('201', '5', '**a**', true);
  const [voice, text] = w.posts().map((p) => p.body);
  const sent = JSON.parse(voice.payload_json);
  assert.deepEqual([sent.message_reference.message_id, sent.allowed_mentions, sent.content], ['5', { parse: [], replied_user: true }, undefined]);
  assert.deepEqual([text.content, text.message_reference], ['**a**', undefined]);
  answer = failing(403, { code: 50173 });
  await assert.rejects(api.reply('201', '5', 'Hi', true), (e: Error) => !(e instanceof MaybePosted) && /Send Voice Messages/.test(e.message));
  assert.equal(w.posts().length, 3);
});

test('Discord: a voice message is understood once, and its file is loaded without the token', async () => {
  const voice = (id: string, more = {}) => ({
    flags: 8192,
    attachments: [{ id, filename: 'voice-message.ogg', url: 'https://cdn.discordapp.com/attachments/1/2/voice-message.ogg?ex=1', duration_secs: 3.1, ...more }],
  });
  const all = [
    at(40, '13', '', voice('d', { url: 'https://example.com/x' })),
    at(30, '13', '', voice('c', { duration_secs: 900 })),
    at(20, '13', 'written, billing-expert'),
    at(10, '13', '', voice('a')),
  ];
  const w = discord({
    '/channels/201/messages?limit=100': () => all,
    '/channels/201': { id: '201', guild_id: '2' },
    '/guilds/2': GUILD,
    '/guilds/2/members/13': { user: { id: '13' }, roles: [] },
    '/channels/501/messages?after=501&limit=100': () => [said('502', '13', '', voice('a'))],
  });
  const loads: unknown[] = [];
  const get = (async (url: string, o: any) => {
    if (url.startsWith('https://discord.com/')) return w.get(url, o);
    loads.push([new URL(url).host, o.headers]);
    return new Response(SOUND);
  }) as typeof fetch;
  const clips = fakeClips();
  clips.says = 'Billing expert, when?';
  const api = new Discord(TOKEN, get, clips);
  const read = async (o: object) => (await api.read('201', { from: FROM, word: '', ...o })).messages.map((m) => [m.text, !!m.spoken, m.file]);
  const lost = ['', true, 'a voice message'];
  assert.deepEqual(await read({ word: 'billing-expert' }), [[clips.says, true, undefined], ['written, billing-expert', false, undefined], lost, lost]);
  assert.deepEqual(await read({ word: 'someone' }), [lost, lost]);
  assert.deepEqual(await api.replyBy('13', '201', '501', '501'), { text: clips.says, spoken: true });
  assert.deepEqual([clips.heard, loads], [1, [['cdn.discordapp.com', undefined]]]);
  const plain = new Discord(TOKEN, get);
  assert.equal(await plain.replyBy('13', '201', '501', '501'), undefined);
});

test('a post goes one way only, also for Discord, where reading and posting share an address', async () => {
  const ways: string[] = [];
  const reach = reachFetch('Discord', isDiscordPost, () => {}, {
    fetch: (async (_: string, o: any) => (ways.push(`fetch ${o.method}`), Promise.reject(new Error('no')))) as any,
    curl: async (_, o) => (ways.push(`curl ${o?.method}`), new Response('{}')),
    waitMs: 50,
  });
  await assert.rejects(reach('https://discord.com/x', { method: 'POST' }));
  await reach('https://discord.com/x', { method: 'GET' });
  await reach('https://discord.com/x', { method: 'POST' });
  assert.deepEqual(ways, ['fetch POST', 'fetch GET', 'curl GET', 'curl POST']);
});

const BOT = '123456:abcdefghij-klmnopqrst_uv';
const ME = { id: 1, is_bot: true, username: 'my_bot' };
const telegram = (answers: Record<string, unknown>) => {
  const wrapped = Object.fromEntries(
    Object.entries({ getMe: ME, getWebhookInfo: { url: '' }, ...answers }).map(([k, v]) => [
      `/${k}`,
      (a: Asked) => {
        const x: any = typeof v === 'function' ? (v as Answer)(a) : v;
        return x instanceof Error || x?.status ? x : { ok: true, result: x };
      },
    ]),
  );
  return web(`https://api.telegram.org/bot${BOT}`, wrapped);
};
const KIM = { id: 13, first_name: 'Kim', last_name: 'Lee', username: 'kim' };
const GROUP = { id: -77, type: 'supergroup', title: 'Team' };
let last = 0;
const update = (message: any) => ({ update_id: ++last, message: { from: KIM, chat: { id: 13, type: 'private', first_name: 'Kim' }, ...message } });

test('Telegram: chats are those where something happened, and a bot that others read is refused', async () => {
  const { get } = telegram({
    getUpdates: [
      update({ text: '/start' }),
      update({ chat: GROUP, text: '/start', from: { id: 14, first_name: 'Sam' } }),
      { update_id: ++last, my_chat_member: { chat: { id: -78, type: 'group', title: 'Old' }, new_chat_member: { status: 'member' } } },
      { update_id: ++last, my_chat_member: { chat: { id: -78, title: 'Old' }, new_chat_member: { status: 'kicked' } } },
    ],
    getChat: KIM,
    getChatAdministrators: [{ user: KIM }, { user: { id: 9, is_bot: true, first_name: 'B' } }],
  });
  const api = new Telegram(BOT, get);
  assert.deepEqual(await api.channels(), [
    { id: '13', name: 'Kim (private)' },
    { id: '-77', name: 'Team' },
  ]);
  assert.deepEqual(
    [await api.members('13'), await api.members('-77')],
    [
      [{ id: '13', name: 'Kim Lee (kim)' }],
      [
        { id: '13', name: 'Kim Lee (kim)' },
        { id: '14', name: 'Sam' },
      ],
    ],
  );
  assert.deepEqual(await Telegram.signIn(BOT, get), { token: BOT, team: '@my_bot', bot: 'my_bot' });
  await assert.rejects(Telegram.signIn(BOT, telegram({ getWebhookInfo: { url: 'https://x' } }).get), /another service/);
  await assert.rejects(Telegram.signIn('nope', get), /not a bot token/);
  const down = telegram({ getMe: new Error(`https://api.telegram.org/bot${BOT}`) });
  await assert.rejects(Telegram.signIn(BOT, down.get), (e: Error) => !e.message.includes(BOT));
});

test('Telegram: only a reply to the question itself counts, as other workflows can ask in the same chat', async () => {
  let all: unknown[] = [];
  const { get } = telegram({ getUpdates: () => all });
  const reply = () => new Telegram(BOT, get).replyBy('13', '-77', '5', '6');
  const to = (id: number) => ({ chat: GROUP, reply_to_message: { message_id: id } });
  all = [
    update({ chat: GROUP, text: 'yes' }),
    update({ ...to(5), text: 'to another question' }),
    update({ ...to(6), text: 'someone else', from: { id: 14 } }),
    update({ ...to(6), chat: { id: 13 }, text: 'another chat' }),
    update({ ...to(6), text: 'an app', via_bot: { id: 3 } }),
  ];
  assert.equal(await reply(), undefined);
  all.push(update({ ...to(6), text: ' 2 ' }));
  assert.deepEqual(await reply(), { text: '2' });
});

test('Telegram: what other windows may still need stays there, and two at a time take turns', async () => {
  const queue = Array.from({ length: 130 }, (_, i) => ({ ...update({ text: `m${i}`, reply_to_message: { message_id: i } }), update_id: i }));
  let from = 0;
  let conflicts = 1;
  const { get, asked } = telegram({
    getUpdates: ({ body }: Asked) => {
      if (conflicts-- > 0) return failing(409, { ok: false, description: 'Conflict: terminated by other getUpdates request' });
      from = body.offset ?? from;
      return queue.filter((u) => u.update_id >= from).slice(0, 100);
    },
  });
  const api = new Telegram(BOT, get, 1);
  assert.deepEqual(await api.replyBy('13', '13', '1', '129'), { text: 'm129' }, 'the newest arrives although there are more than one page');
  assert.equal(from, 50, 'and the last ones are left');
  assert.deepEqual(await api.replyBy('13', '13', '1', '129'), { text: 'm129' });
  assert.ok(asked.length < 6);
  conflicts = 99;
  await assert.rejects(api.channels(), /Another program/);
});

test('Telegram: a question is formatted, safe, and asks for a reply; a note does not', async () => {
  const { get, posts } = telegram({ sendMessage: { message_id: 6 } });
  const api = new Telegram(BOT, get);
  assert.equal(await api.post('13', '## The **plan**\n**Go on** <b>?', { to: '13' }), '6');
  const { text, parse_mode, reply_markup } = posts().at(-1)!.body;
  assert.deepEqual([text, parse_mode, reply_markup], ['<b>The plan</b>\n<b>Go on</b> &lt;b&gt;?', 'HTML', { force_reply: true }]);
  await api.post('-77', 'Go on?', { to: '13', thread: '5' });
  const group = posts().at(-1)!.body;
  assert.deepEqual([group.text, group.reply_markup.selective, group.reply_parameters.message_id], ['<a href="tg://user?id=13">For you</a>: Go on?', true, 5]);
  await api.post('13', 'Got it.', { thread: '6' });
  assert.equal(posts().at(-1)!.body.reply_markup, undefined);
  await assert.rejects(new Telegram(BOT, telegram({ sendMessage: new Error('gone') }).get).post('13', 'Hi'), MaybePosted);
  await assert.rejects(new Telegram(BOT, telegram({ sendMessage: failing(403, { ok: false, description: 'Forbidden: bot was blocked by the user' }) }).get).post('13', 'Hi'), /press Start/);
});

test('Telegram: messages of a chat come in, without Start and the replies to questions', async () => {
  const T0 = Date.parse(FROM) / 1000;
  let n = 0;
  const message = (s: number, more: object) => update({ message_id: ++n, date: T0 + s, ...more });
  let chat: object = GROUP;
  let status = 'administrator';
  const inGroup = { chat: GROUP };
  const all = [
    message(-5, { ...inGroup, text: 'old' }),
    message(1, { ...inGroup, text: '/start@my_bot' }),
    message(2, { ...inGroup, text: '1', reply_to_message: { message_id: 1, from: { id: 123456, is_bot: true } } }),
    message(3, { ...inGroup, text: 'It breaks' }),
    message(4, { ...inGroup, caption: 'See', photo: [{}], from: { id: 14, first_name: 'Sam' } }),
    message(5, { ...inGroup, voice: {} }),
    message(6, { ...inGroup, new_chat_members: [KIM] }),
    message(7, { ...inGroup, text: 'as the group', from: { id: 1087968824, is_bot: true, first_name: 'Group' }, sender_chat: GROUP }),
    message(8, { text: 'only for the bot' }),
  ];
  const { get } = telegram({ getUpdates: () => all, getChat: () => chat, getChatMember: () => failing(200, { ok: true, result: { status } }), getChatAdministrators: [{ user: KIM }] });
  const api = new Telegram(BOT, get);
  const read = async (o: object = {}, channel = '-77') => api.read(channel, { from: FROM, word: '', ...o });
  const { messages, cursor } = await read();
  assert.deepEqual(
    messages.map((m) => [m.author, m.text, m.file, m.trusted]),
    [
      ['Kim Lee', 'It breaks', undefined, true],
      ['Sam', 'See', 'a picture', true],
      ['Kim Lee', '', 'a voice message', true],
      ['Team', 'as the group', undefined, false],
    ],
  );
  assert.deepEqual([cursor, messages[0].url, messages[0].at], ['8', '', '2026-01-01T00:00:03.000Z']);
  assert.deepEqual(
    (await read({ latest: 20, word: 'O' })).messages.map((m) => m.text),
    ['old', 'as the group'],
  );
  assert.deepEqual((await read({ cursor })).messages, []);
  const alone = (await read({}, '13')).messages;
  assert.deepEqual([alone.map((m) => [m.text, m.trusted]), alone[0].url], [[['only for the bot', true]], 'https://t.me/my_bot']);

  // Anyone can join a public one.
  chat = { ...GROUP, username: 'team' };
  assert.deepEqual(
    (await read()).messages.map((m) => m.trusted),
    [true, false, true, false],
  );
  status = 'member';
  await assert.rejects(read(), /does not see what is written in this group.*administrator/);
});

test('Telegram: a question can be a voice message with its text, and is still asked without a voice', async () => {
  let n = 5;
  const all: unknown[] = [];
  let voice: unknown = () => ({ message_id: ++n });
  const log: string[] = [];
  const w = telegram({ sendVoice: (a: Asked) => (typeof voice === 'function' ? voice(a) : voice), sendMessage: () => ({ message_id: ++n }), getUpdates: () => all });
  const clips = fakeClips();
  const api = new Telegram(BOT, w.get, undefined, undefined, clips, (text) => log.push(text));
  assert.equal(await api.post('13', '**Go on** & on?', { to: '13', thread: '3', aloud: 'Go on?' }), '6');
  const { voice: file, ...fields } = w.posts().at(-1)!.body;
  assert.deepEqual(fields, {
    chat_id: '13',
    caption: '<b>Go on</b> &amp; on?',
    parse_mode: 'HTML',
    duration: '2',
    reply_parameters: '{"message_id":3,"allow_sending_without_reply":true}',
    reply_markup: '{"force_reply":true}',
  });
  assert.deepEqual([clips.spoken, file.type, new Uint8Array(await file.arrayBuffer())], [['Go on?'], 'audio/ogg', SOUND]);

  // Too long for below a voice message: a reply to any of them is the answer.
  const id = await api.post('13', 'word '.repeat(900), { to: '13', aloud: 'Words.' });
  const sent = w
    .posts()
    .filter((p) => p.path.startsWith('/send'))
    .slice(1);
  assert.deepEqual(
    sent.map((p) => [p.path, !!p.body.caption, !!p.body.reply_markup]),
    [
      ['/sendVoice', false, false],
      ['/sendMessage', false, false],
      ['/sendMessage', false, true],
    ],
  );
  assert.equal(id, '9');
  all.push(update({ text: 'fine', reply_to_message: { message_id: 7 } }));
  assert.deepEqual(await api.replyBy('13', '13', '3', id), { text: 'fine' });

  const paths = () =>
    w
      .posts()
      .map((p) => p.path)
      .filter((p) => p.startsWith('/send'));
  clips.sound = new Error('no voice');
  await api.post('13', 'Go on?', { to: '13', aloud: 'Go on?' });
  assert.equal(paths().at(-1), '/sendMessage');
  clips.sound = CLIP;
  voice = failing(400, { ok: false, description: 'Bad Request: VOICE_MESSAGES_FORBIDDEN' });
  await api.post('13', 'Go on?', { to: '13', aloud: 'Go on?' });
  assert.deepEqual(paths().slice(-2), ['/sendVoice', '/sendMessage']);
  voice = new Error('gone');
  await assert.rejects(api.post('13', 'Go on?', { to: '13', aloud: 'Go on?' }), MaybePosted);
  assert.equal(paths().at(-1), '/sendVoice', 'it could be there already');
  assert.deepEqual(
    log.map((x) => /^without a voice: (no voice|Telegram answered: .*FORBIDDEN)$/.test(x)),
    [true, true],
    'so that the user can find out why',
  );
});

test('Telegram: an answer with a voice is not sent without one, as the user chose it', async () => {
  let n = 5;
  const w = telegram({ sendVoice: () => ({ message_id: ++n }), sendMessage: () => ({ message_id: ++n }) });
  const clips = fakeClips();
  const api = new Telegram(BOT, w.get, undefined, undefined, clips);
  const sent = () => w.posts().filter((p) => p.path.startsWith('/send'));
  await api.reply('-77', '5', '<b>a</b>', true);
  const { caption, parse_mode, reply_parameters } = sent()[0].body;
  assert.deepEqual([caption, parse_mode, JSON.parse(reply_parameters).message_id], ['<b>a</b>', undefined, 5]);
  await api.reply('-77', '5', 'word '.repeat(300), true);
  assert.deepEqual(
    sent()
      .slice(1)
      .map((p) => [p.path, !!p.body.reply_parameters]),
    [
      ['/sendVoice', true],
      ['/sendMessage', false],
    ],
  );
  clips.sound = undefined; // only code: nothing to say
  await api.reply('-77', '5', '`x`', true);
  assert.equal(sent().at(-1)!.path, '/sendMessage');
  clips.sound = new Error('no voice');
  await assert.rejects(api.reply('-77', '5', 'Hi', true), /no voice/);
  assert.equal(sent().length, 4);
  await api.reply('-77', '5', 'Hi');
  assert.equal(sent().at(-1)!.path, '/sendMessage');
});

test('Telegram: a voice message is understood once, and one that is not comes in too', async () => {
  const T0 = Date.parse(FROM) / 1000;
  const voice = (id: string, more = {}) => ({ file_id: `f-${id}`, file_unique_id: id, duration: 3, ...more });
  const all = [
    update({ message_id: 1, date: T0 + 1, voice: voice('a') }),
    update({ message_id: 2, date: T0 + 2, text: 'two, written' }),
    update({ message_id: 3, date: T0 + 3, voice: voice('b', { duration: 900 }) }),
    update({ message_id: 4, date: T0 + 4, voice: voice('c'), reply_to_message: { message_id: 9, from: { id: 123456 } } }),
  ];
  const w = telegram({ getUpdates: () => all, getFile: { file_path: 'voice/1.oga' }, getChat: KIM });
  let isDown = false;
  const get = (async (url: string, o: any) => {
    if (!String(url).includes('/file/')) return w.get(url, o);
    assert.equal(url, `https://api.telegram.org/file/bot${BOT}/voice/1.oga`);
    if (isDown) throw new Error(url);
    return new Response(SOUND);
  }) as typeof fetch;
  const clips = fakeClips();
  const api = new Telegram(BOT, get, undefined, undefined, clips);
  const read = async (word: string) => (await api.read('13', { from: FROM, word })).messages.map((m) => [m.text, !!m.spoken, m.file]);
  const long = ['', true, 'a voice message'];
  assert.deepEqual(await read(''), [['Two.', true, undefined], ['two, written', false, undefined], long]);
  assert.deepEqual(await read('two'), [['Two.', true, undefined], ['two, written', false, undefined], long]);
  assert.deepEqual(await read('three'), [long], 'the text to look for can be spoken too');
  assert.equal(clips.heard, 1);
  clips.says = 'Workflow admin, how are my workflows?';
  const other = new Telegram(BOT, get, undefined, undefined, clips);
  assert.deepEqual(
    (await other.read('13', { from: FROM, word: 'workflow-admin' })).messages.map((m) => m.text),
    [clips.says, ''],
    'nobody says a hyphen',
  );
  clips.says = 'Two.';
  const later = new Date((T0 + 100) * 1000).toISOString();
  assert.deepEqual(
    (await api.read('13', { from: later, word: 'two', latest: 2 })).messages.map((m) => m.text),
    ['two, written', ''],
  );

  isDown = true;
  const lost = await api.replyBy('13', '13', '1', '9');
  assert.deepEqual([lost?.text, lost?.spoken], ['', true]);
  assert.match(lost!.problem!, /could not be loaded/);
  assert.ok(!lost!.problem!.includes(BOT), 'the address holds the token');
  isDown = false;
  assert.deepEqual(await api.replyBy('13', '13', '1', '9'), { text: 'Two.', spoken: true }, 'a problem is not kept');
  assert.equal(await new Telegram(BOT, get).replyBy('13', '13', '1', '9'), undefined);
});

test('a voice message is a post, so it goes one way only', () => {
  assert.deepEqual(
    ['https://slack.com/api/files.completeUploadExternal', 'https://files.slack.com/upload/v1/a', 'https://slack.com/api/files.getUploadURLExternal', 'https://files.slack.com/files-tmb/a'].map(
      (url) => isSlackPost(url),
    ),
    [true, true, false, false],
  );
  assert.deepEqual(
    ['sendVoice', 'sendMessage', 'getFile', 'getUpdates'].map((m) => isTelegramPost(`https://api.telegram.org/bot1/${m}`)),
    [true, true, false, false],
  );
});

test('Telegram: what is taken from there stays for others, and goes when it is disconnected', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const T0 = Date.parse(FROM) / 1000;
  let queue = Array.from({ length: 230 }, (_, i) => ({ update_id: i, message: { message_id: i + 1, date: T0 + i, from: KIM, chat: { id: 13, type: 'private', first_name: 'Kim' }, text: `m${i}` } }));
  const { get } = telegram({
    getUpdates: ({ body }: Asked) => {
      queue = queue.filter((u) => u.update_id >= (body.offset ?? 0));
      return queue.slice(0, 100);
    },
  });
  const kept = new Map<string, string>([['antiphon.telegram', JSON.stringify({ token: BOT, team: '@my_bot', bot: 'my_bot' })]]);
  const secrets = { get: async (k: string) => kept.get(k), store: async (k: string, v: string) => void kept.set(k, v), delete: async (k: string) => void kept.delete(k) };
  const windows = [1, 2].map(() => new TelegramSignIn(secrets, () => {}, { get, dir }));
  for (const w of windows) assert.equal((await (await w.api()).read('13', { from: FROM, word: '' })).messages.length, 230);
  assert.ok(queue.length < 100, 'Telegram has deleted the others');
  assert.equal(await windows[0].api(), await windows[0].api(), 'it is made once');
  const folder = path.join(dir, '123456', 'journal');
  const [file] = fs.readdirSync(folder);
  assert.equal(fs.statSync(path.join(folder, file)).mode & 0o077, 0, 'nobody else can read it');
  fs.utimesSync(path.join(folder, file), 1, 1);
  assert.ok(new TakenUpdates(folder).read().length < 230, 'only for a day');
  await windows[0].signOut();
  assert.deepEqual([fs.existsSync(folder), kept.size], [false, 0]);
});

test('a place names a messenger that is known, and one from before is in Slack', () => {
  const place = { channel: 'C1', name: 'builds', person: 'U1', personName: 'Kim' };
  assert.equal(cleanPlace(place)?.on, 'slack');
  assert.equal(cleanPlace({ ...place, on: 'discord' }), undefined, 'these are no ids of Discord');
  assert.equal(cleanPlace({ ...place, on: 'constructor' as any }), undefined);
  assert.ok(cleanPlace({ ...place, on: 'slack', channel: 'C1', person: 'U1' }));
  assert.ok(cleanPlace({ ...place, on: 'telegram', channel: '-1001234567890', person: '13' }));
  const kept: Record<string, unknown> = { [ASK_PLACES]: { a: place, b: 'off', c: { ...place, person: '' } } };
  assert.deepEqual(allPlaces({ recall: <T>(key: string) => kept[key] as T }), { a: { on: 'slack', ...place }, b: 'off' });
  const spoken = { on: 'telegram', channel: '123456', name: 'Kim', person: '123456', personName: 'Kim', aloud: true } as const;
  assert.equal(cleanPlace(spoken)!.aloud, true);
  assert.equal(cleanPlace({ ...spoken, aloud: 'yes' as any })!.aloud, undefined);
});

test('the page connects Discord by its own steps, and the token goes only to the extension', async (t) => {
  const kept = new Map<string, string>();
  const secrets = { get: async (k: string) => kept.get(k), store: async (k: string, v: string) => void kept.set(k, v), delete: async (k: string) => void kept.delete(k) };
  const log: string[] = [];
  const urls: string[] = [];
  const account = new DiscordSignIn(secrets, (x) => log.push(x), { get: discord({}).get });
  const h = messengersHandlers({ messengers: { discord: account }, openUrl: async (url: string) => void urls.push(url), changed: () => {} } as unknown as HubContext);
  const p = await openHub('connectors', {
    'runs.places': () => ({ copy: true, last: 'copy' }),
    'hub.confirm': () => true,
    ...h,
    'messengers.channels': () => [],
    'inbox.list': async () => ({ connectors: [], events: [], workflows: [], assistants: [], repo: '', connected: { discord: (await account.account())?.team } }),
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  const click = async (key: string) => {
    p.$(`[data-key="${key}"]`).click();
    await p.settle(60);
  };
  await p.settle(60);
  p.button('New connector').click();
  await click('discord.steps');
  assert.match(p.text('.kinds'), /Message Content Intent/);
  await click('discord.newApp');
  p.fill('[data-key="discord.token"]', TOKEN);
  await click('discord.connect');
  // The next step comes by itself, and says how the bot gets into a server.
  assert.match(p.text('.detail'), /Chat from Discord.*The bot is in no server yet.*Start chatting/);
  assert.equal(p.$('[data-key="chat.start"]').disabled, true);
  await click('form.invite');
  await click('chat.cancel');
  assert.match(p.text('.kinds'), /Connected to Antiphon\./);
  assert.deepEqual(
    urls.map((u) => new URL(u).pathname),
    ['/developers/applications', '/oauth2/authorize'],
  );
  assert.ok(kept.has('antiphon.discord') && !log.join().includes(TOKEN) && !p.text('body').includes(TOKEN));
  await click('discord.disconnect');
  assert.equal(kept.size, 0);
  await assert.rejects(async () => h['messengers.channels']({ on: 'discord' }), /Discord is not connected/);
  assert.throws(() => h['messengers.newApp']({ on: 'constructor' as any }), /unknown messenger/);
});

/** Slack's web API, and where it keeps files. */
function slackWeb(answers: Record<string, unknown>) {
  const asked: { to: string; body: any; auth: boolean }[] = [];
  const get = (async (url: string, o: any) => {
    const to = url.replace('https://slack.com/api/', '');
    asked.push({ to, body: o.body instanceof URLSearchParams ? Object.fromEntries(o.body) : o.body, auth: !!o.headers?.authorization });
    const found = answers[to];
    const answer: any = typeof found === 'function' ? found() : found;
    if (answer instanceof Error || answer === undefined) throw answer ?? new Error(`the test has no answer for ${to}`);
    return answer instanceof Uint8Array ? new Response(new Uint8Array(answer)) : new Response(JSON.stringify({ ok: true, ...answer }));
  }) as typeof fetch;
  return { asked, get };
}
const UPLOAD = 'https://files.slack.com/upload/v1/abc';
const sending = (more: Record<string, unknown> = {}) =>
  slackWeb({ 'auth.test': {}, 'chat.postMessage': { ts: '5.1' }, 'files.getUploadURLExternal': { upload_url: UPLOAD, file_id: 'F1' }, [UPLOAD]: SOUND, 'files.completeUploadExternal': {}, ...more });

test('Slack: a question comes as text, and then as a voice message in its thread', async () => {
  const w = sending();
  const clips = fakeClips();
  assert.equal(await new Slack('xoxb-1', w.get, clips).post('C1', '**Go on?**', { to: 'U1', aloud: 'Go on aloud?' }), '5.1');
  assert.deepEqual(
    w.asked.map((a) => a.to),
    ['auth.test', 'chat.postMessage', 'files.getUploadURLExternal', UPLOAD, 'files.completeUploadExternal'],
  );
  assert.deepEqual([clips.spoken, w.asked[2].body, w.asked[3].body, w.asked[3].auth], [['Go on aloud?'], { filename: 'voice.m4a', length: '256' }, SOUND, false]);
  assert.deepEqual(w.asked[4].body, { files: '[{"id":"F1","title":"Voice message"}]', channel_id: 'C1', thread_ts: '5.1' });
  const log: string[] = [];
  const old = sending({ 'files.getUploadURLExternal': { ok: false, error: 'missing_scope' } });
  assert.equal(await new Slack('xoxb-1', old.get, clips, (x) => log.push(x)).post('C1', 'Go on?', { thread: '1.1', aloud: 'Go on?' }), '5.1');
  assert.match(log.join(), /^without a voice: .*files:read and files:write.*Reinstall/);
});

test('Slack: an answer with a voice is not sent without one, as the user chose it', async () => {
  const w = sending();
  await new Slack('xoxb-1', w.get, fakeClips()).reply('C1', '1.1', 'Hi', true);
  assert.deepEqual(
    w.asked.map((a) => a.to),
    ['files.getUploadURLExternal', UPLOAD, 'auth.test', 'chat.postMessage', 'files.completeUploadExternal'],
  );
  for (const more of [{ 'files.getUploadURLExternal': { ok: false, error: 'missing_scope' } }, { [UPLOAD]: new Error('gone') }]) {
    const old = sending(more);
    await assert.rejects(new Slack('xoxb-1', old.get, fakeClips()).reply('C1', '1.1', 'Hi', true), (e: Error) => !(e instanceof MaybePosted));
    assert.ok(!old.asked.some((a) => a.to === 'chat.postMessage'), 'nothing is posted');
  }
  const half = sending({ 'files.completeUploadExternal': new Error('gone') });
  await assert.rejects(new Slack('xoxb-1', half.get, fakeClips()).reply('C1', '1.1', 'Hi', true), (e: Error) => e instanceof MaybePosted && /text was posted/.test(e.message));
});

test('Slack: a voice message is understood once, and the token goes only to Slack', async () => {
  const T0 = Date.parse(FROM) / 1000;
  const COPY = 'https://files.slack.com/files-tmb/T1-F1/audio_message_audio.mp4';
  const voice = (ts: number, id = 'F1', more = {}) => ({
    user: 'U1',
    ts: `${T0 + ts}.000100`,
    subtype: 'file_share',
    text: '',
    files: [{ id, subtype: 'slack_audio', name: 'audio_message.webm', duration_ms: 2280 }],
    ...more,
  });
  let file: unknown = { mimetype: 'audio/webm' };
  let looks = 0;
  const w = slackWeb({
    'auth.test': { bot_id: 'B1', team_id: 'T1', url: 'https://acme.slack.com/' },
    'users.info': { user: { id: 'U1', name: 'kim', team_id: 'T1' } },
    'conversations.history': {
      messages: [{ ...voice(30, 'F3'), files: [{ id: 'F3', name: 'song.mp3', mimetype: 'audio/mpeg' }] }, { user: 'U1', ts: `${T0 + 20}.000100`, text: 'written, billing-expert' }, voice(10)],
    },
    'conversations.replies': { messages: [voice(40, 'F1', { bot_id: 'B1' }), voice(50)] },
    // Slack makes the copy a moment later.
    'files.info': () => (looks++, looks === 2 && (file = { mimetype: 'audio/webm', aac: COPY }), { file }),
    [COPY]: SOUND,
  });
  const clips = fakeClips();
  clips.says = 'Billing expert, when?';
  const slack = () => new Slack('xoxb-1', w.get, clips, undefined, 1);
  const api = slack();
  const read = async (word: string) => (await api.read('C1', { from: FROM, word })).messages.map((m) => [m.text, !!m.spoken, m.file]);
  assert.deepEqual(await read(''), [
    [clips.says, true, undefined],
    ['written, billing-expert', false, undefined],
    ['', false, 'song.mp3'],
  ]);
  assert.deepEqual((await read('billing-expert')).length, 2);
  assert.deepEqual(await api.replyBy('U1', 'C1', '1.1', '1.1'), { text: clips.says, spoken: true });
  assert.deepEqual([clips.heard, looks, w.asked.filter((a) => a.to === COPY).map((a) => a.auth)], [1, 2, [true]]);

  for (const [other, problem] of [
    [{ aac: 'https://files.slack.com.example.com/x' }, /not kept by Slack/],
    [{ mimetype: 'audio/mp4', url_private: 'https://example.com/x', is_external: true }, /not kept by Slack/],
    [{ mimetype: 'audio/webm' }, /not prepared/],
  ] as const) {
    file = other;
    assert.match((await slack().replyBy('U1', 'C1', '1.1', '1.1'))!.problem!, problem);
  }
  assert.ok(!w.asked.some((a) => a.to.includes('example.com')));
  assert.equal(await new Slack('xoxb-1', w.get).replyBy('U1', 'C1', '1.1', '1.1'), undefined);
});

test('a message that begins with the start of a run’s id is an answer to that run, in any messenger', async () => {
  const ID = '1a2b3c4d';
  assert.deepEqual(taggedBy('1a2b yes', ID), { tagged: '1a2b', text: 'yes' });
  assert.deepEqual(taggedBy(' 1A2B3C: go on with the blue one', ID), { tagged: '1a2b3c', text: 'go on with the blue one' });
  assert.deepEqual(taggedBy('[1a2b3c4d] 2', ID), { tagged: '1a2b3c4d', text: '2' });
  for (const no of ['1a2 yes', '1a2c yes', '1a2b', 'yes 1a2b', '1a2byes', '1a2b3c4d5 yes']) assert.equal(taggedBy(no, ID), undefined, no);

  // Telegram: a new message in the chat, not a reply to something else, and only after the question.
  let all: unknown[] = [];
  const t = telegram({ getUpdates: () => all });
  const telegramReply = () => new Telegram(BOT, t.get).replyBy('13', '-77', '5', '6', ID);
  all = [
    update({ chat: GROUP, text: '1a2b too early', message_id: 4 }),
    update({ chat: GROUP, text: '1a2b to something else', message_id: 7, reply_to_message: { message_id: 3 } }),
    update({ chat: GROUP, text: '1a2b someone else', message_id: 8, from: { id: 14 } }),
    update({ chat: GROUP, text: '9f9f not this run', message_id: 9 }),
  ];
  assert.equal(await telegramReply(), undefined);
  all.push(update({ chat: GROUP, text: '1a2b Blue', message_id: 10 }));
  assert.deepEqual(await telegramReply(), { text: 'Blue', tagged: '1a2b' });
  assert.equal(await new Telegram(BOT, t.get).replyBy('13', '-77', '5', '6'), undefined, 'only with the id of the run');
  all.push(update({ chat: GROUP, text: 'the reply', reply_to_message: { message_id: 6 } }));
  assert.deepEqual(await telegramReply(), { text: 'the reply' }, 'a reply to the question comes first');

  // Slack: in the channel itself, not in another thread.
  let history: unknown[] = [];
  const s = slackWeb({ 'conversations.replies': { messages: [] }, 'conversations.history': () => ({ messages: [...history].reverse() }) });
  const slackReply = () => new Slack('xoxb-1', s.get).replyBy('U1', 'C1', '1.1', '5.1', ID);
  history = [
    { user: 'U1', ts: '5.2', thread_ts: '2.2', text: '1a2b in another thread' },
    { user: 'U2', ts: '5.3', text: '1a2b not theirs' },
  ];
  assert.equal(await slackReply(), undefined);
  history.push({ user: 'U1', ts: '5.4', text: '1a2b yes &amp; more' }, { user: 'U1', ts: '5.5', text: '1a2b later' });
  assert.deepEqual(await slackReply(), { text: 'yes & more', tagged: '1a2b' });
  assert.equal(s.asked.find((a) => a.to === 'conversations.history')!.body.oldest, '5.1');

  // Discord: the channel, not the thread, which is a channel of its own.
  let main: unknown[] = [];
  const d = discord({ '/channels/501/messages?after=502&limit=100': [], '/channels/201/messages?after=502&limit=100': () => [...main].reverse() });
  const discordReply = () => new Discord(TOKEN, d.get).replyBy('13', '201', '501', '502', ID);
  main = [said('503', '13', '1a2b a reply to another', { type: 19 }), said('504', '14', '1a2b not theirs')];
  assert.equal(await discordReply(), undefined);
  main.push(said('505', '13', '1a2b 2'));
  assert.deepEqual(await discordReply(), { text: '2', tagged: '1a2b' });
});

test('a plain message answers the only question that waits, in Slack, Discord and Telegram alike, but never a command', async () => {
  // Telegram: after the question, not a reply to something else, only from the chosen person.
  let all: unknown[] = [];
  const t = telegram({ getUpdates: () => all });
  const telegramReply = (plain: boolean) => new Telegram(BOT, t.get).replyBy('13', '-77', '5', '6', undefined, plain);
  all = [
    update({ chat: GROUP, text: 'too early', message_id: 4 }),
    update({ chat: GROUP, text: 'someone else', message_id: 8, from: { id: 14 } }),
    update({ chat: GROUP, text: '/sessions', message_id: 9 }),
  ];
  assert.equal(await telegramReply(true), undefined);
  all.push(update({ chat: GROUP, text: 'Blue', message_id: 10 }));
  assert.equal(await telegramReply(false), undefined, 'only when one question waits');
  assert.deepEqual(await telegramReply(true), { text: 'Blue', plain: true });

  // Slack: in the channel itself, not in another thread.
  let history: unknown[] = [];
  const s = slackWeb({ 'conversations.replies': { messages: [] }, 'conversations.history': () => ({ messages: [...history].reverse() }) });
  const slackReply = (plain: boolean) => new Slack('xoxb-1', s.get).replyBy('U1', 'C1', '1.1', '5.1', undefined, plain);
  history = [
    { user: 'U1', ts: '5.2', thread_ts: '2.2', text: 'in another thread' },
    { user: 'U2', ts: '5.3', text: 'not theirs' },
  ];
  assert.equal(await slackReply(true), undefined);
  history.push({ user: 'U1', ts: '5.4', text: 'the blue one' });
  assert.equal(await slackReply(false), undefined);
  assert.deepEqual(await slackReply(true), { text: 'the blue one', plain: true });

  // Discord: the channel, not the thread.
  let main: unknown[] = [];
  const d = discord({ '/channels/501/messages?after=502&limit=100': [], '/channels/201/messages?after=502&limit=100': () => [...main].reverse() });
  const discordReply = (plain: boolean) => new Discord(TOKEN, d.get).replyBy('13', '201', '501', '502', undefined, plain);
  main = [said('503', '13', 'a reply to another', { type: 19 }), said('504', '14', 'not theirs')];
  assert.equal(await discordReply(true), undefined);
  main.push(said('505', '13', 'two'));
  assert.equal(await discordReply(false), undefined);
  assert.deepEqual(await discordReply(true), { text: 'two', plain: true });
});

test('each messenger says who wrote a message by id, so that the remote chat can keep to one person', async () => {
  const s = slackWeb({
    'auth.test': { user_id: 'B', bot_id: 'B1', url: 'https://x.slack.com/', team_id: 'T1' },
    'conversations.history': { messages: [{ user: 'U1', ts: '9.1', text: 'hi' }] },
    'users.info': { user: { id: 'U1', name: 'kim', team_id: 'T1', profile: {} } },
  });
  const [slackMessage] = (await new Slack('xoxb-1', s.get).read('C1', { from: FROM, word: '' })).messages;
  assert.equal(slackMessage?.authorId, 'U1');
  const tg = telegram({ getUpdates: [update({ text: 'hello', message_id: 3, date: Date.parse(FROM) / 1000 + 5 })], getChat: KIM });
  const [telegramMessage] = (await new Telegram(BOT, tg.get).read('13', { from: FROM, word: '' })).messages;
  assert.equal(telegramMessage.authorId, '13');
});

test('re-review: a window that reads while another merges the journal still gets every update', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-journal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Math.floor(Date.now() / 1000);
  const journal = new TakenUpdates(dir);
  for (let i = 0; i < 41; i++) journal.add([{ update_id: i, message: { message_id: i, date: now, text: `m${i}` } }]);
  // Under the limit again after the merge: one file holds all.
  assert.equal(fs.readdirSync(dir).length, 1);
  for (let i = 41; i < 80; i++) journal.add([{ update_id: i, message: { message_id: i, date: now, text: `m${i}` } }]);
  assert.equal(fs.readdirSync(dir).length, 40, 'at the limit, not merged yet');
  // A reader has listed the files, and while it reads the first, the owner adds one more and merges them all.
  const real = createRequire(__filename)('node:fs') as typeof fs;
  const read = real.readFileSync;
  let merged = false;
  t.mock.method(real, 'readFileSync', function (this: unknown, ...args: any[]) {
    const out = (read as any).apply(this, args);
    if (!merged && String(args[0]).startsWith(dir)) {
      merged = true;
      new TakenUpdates(dir).add([{ update_id: 80, message: { message_id: 80, date: now, text: 'm80' } }]);
    }
    return out;
  });
  const ids = new TakenUpdates(dir).read().map((u) => u.update_id);
  assert.ok(merged, 'the merge ran in the middle of the read');
  assert.deepEqual(
    ids.filter((i) => i < 80),
    Array.from({ length: 80 }, (_, i) => i),
    'nothing that was there is missed',
  );
});

test('each messenger posts a picture with its text', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'picture-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, 'status.jpg');
  fs.writeFileSync(file, SOUND);
  const bytes = async (x: any) => [x.name, x.type, new Uint8Array(await x.arrayBuffer()).length];

  const tg = telegram({ sendPhoto: { message_id: 1 }, sendMessage: { message_id: 2 } });
  await new Telegram(BOT, tg.get).postPicture('13', file, '2 working');
  const photo = tg.posts().at(-1)!;
  assert.deepEqual([photo.path, photo.body.chat_id, photo.body.caption, await bytes(photo.body.photo)], ['/sendPhoto', '13', '2 working', ['antiphon.jpg', 'image/jpeg', 256]]);
  // A picture takes only a short text.
  await new Telegram(BOT, tg.get).postPicture('13', file, 'x'.repeat(2000));
  assert.deepEqual(
    tg
      .posts()
      .filter((a) => a.path.startsWith('/send'))
      .slice(-2)
      .map((a) => [a.path, !!a.body.caption]),
    [
      ['/sendPhoto', false],
      ['/sendMessage', false],
    ],
  );

  const d = discord({ 'POST /channels/201/messages': { id: '1' } });
  await new Discord(TOKEN, d.get).postPicture('201', file, '2 working');
  const { body } = d.posts().at(-1)!;
  assert.deepEqual([JSON.parse(body.payload_json).content, await bytes(body['files[0]'])], ['2 working', ['antiphon.jpg', 'image/jpeg', 256]]);
  const refused = discord({ 'POST /channels/201/messages': failing(403, { code: 50013, message: 'Missing Permissions' }) });
  await assert.rejects(new Discord(TOKEN, refused.get).postPicture('201', file, 'x'), /may not send pictures here.*Attach Files/);

  const s = sending();
  await new Slack('xoxb-1', s.get).postPicture('C1', file, '2 working');
  const done = s.asked.at(-1)!;
  assert.deepEqual([done.to, done.body.channel_id, done.body.initial_comment, s.asked.find((a) => a.to === UPLOAD)!.auth], ['files.completeUploadExternal', 'C1', '2 working', false]);
});
