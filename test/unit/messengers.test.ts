import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HubContext } from '../../src/hub/context';
import { MaybePosted, partsOf } from '../../src/messengers/api';
import { Discord, inviteUrl } from '../../src/messengers/discord';
import { DiscordSignIn } from '../../src/messengers/discordSignIn';
import { messengersHandlers } from '../../src/messengers/handlers';
import { isDiscordPost, reachFetch } from '../../src/messengers/reach';
import { Telegram } from '../../src/messengers/telegram';
import { allPlaces, ASK_PLACES, cleanPlace } from '../../src/workflows/askPlaces';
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
    const a = { method: o.method, path: url.replace(base, ''), body: o.body && JSON.parse(o.body) };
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

test('Discord: a bot that could not read replies is not connected, and a link asks for few rights', async () => {
  assert.deepEqual(await Discord.signIn(TOKEN, discord({}).get), { token: TOKEN, team: 'Antiphon', app: '900' });
  await assert.rejects(Discord.signIn(TOKEN, discord({ '/applications/@me': { ...APP, flags: 1 << 15 } }).get), /can not read replies yet.*Message Content Intent/);
  assert.ok(await Discord.signIn(TOKEN, discord({ '/applications/@me': { ...APP, flags: 0, flags_new: String(1 << 18) } }).get));
  await assert.rejects(Discord.signIn('a-client-secret', discord({}).get), /not a bot token/);
  const bad = discord({ '/applications/@me': failing(401, { message: '401: Unauthorized', code: 0 }) });
  await assert.rejects(Discord.signIn(TOKEN, bad.get), (e: Error) => /Connect Discord again/.test(e.message) && !e.message.includes('secret'));
  const rights = BigInt(new URL(inviteUrl('900')).searchParams.get('permissions')!);
  assert.deepEqual([3n, 5n, 10n, 11n, 13n, 16n, 17n, 35n, 38n].filter((bit) => rights & (1n << bit)), [10n, 11n, 16n, 35n, 38n]);
});

test('Discord: lists text channels, and who made the bot, owns the server or wrote lately', async () => {
  const member = (id: string, more = {}) => ({ user: { id, username: `u${id}`, global_name: `Name ${id}` }, ...more });
  const { get, asked } = discord({
    '/users/@me/guilds': [{ id: '1', name: 'Home' }, { id: '2', name: 'Work' }],
    '/guilds/1/channels': [{ id: '101', type: 0, name: 'general' }, { id: '102', type: 2, name: 'voice' }], '/guilds/2/channels': [{ id: '201', type: 0, name: 'builds' }],
    '/channels/201': { id: '201', guild_id: '2' }, '/guilds/2': { id: '2', owner_id: '12' },
    '/channels/201/messages?limit=100': [said('1', '13', 'Hi'), said('2', '14', 'Bye'), said('3', '900', 'x', { author: { id: '900', bot: true } }), said('4', '15', 'x', { webhook_id: '5' })],
    '/guilds/2/members/11': failing(404, { code: 10007, message: 'Unknown Member' }), '/guilds/2/members/12': member('12'), '/guilds/2/members/13': member('13', { nick: 'Kim' }), '/guilds/2/members/14': { user: { id: '14', username: 'lee' } },
  });
  const api = new Discord(TOKEN, get);
  assert.deepEqual(await api.channels(), [{ id: '201', name: 'builds (Work)' }, { id: '101', name: 'general (Home)' }]);
  assert.deepEqual(await api.members('201'), [{ id: '13', name: 'Kim (u13)' }, { id: '14', name: 'lee' }, { id: '12', name: 'Name 12 (u12)' }]);
  assert.ok(asked.every((a) => a.method === 'GET'));
});

test('Discord: a question notifies one person and opens a thread, and long ones go in parts', async () => {
  let n = 500;
  const { get, posts } = discord({ '/channels/201/messages': () => ({ id: String(++n) }), '/channels/501/messages': () => ({ id: String(++n) }), '/channels/201/messages/501/threads': { id: '501' } });
  const api = new Discord(TOKEN, get);
  const long = `/build: Add a login\n\n${'word '.repeat(500)}\n1. Go on @everyone`;
  assert.equal(await api.post('201', long, { to: '13' }), '501');
  assert.deepEqual(posts().map((p) => p.path), ['/channels/201/messages', '/channels/201/messages/501/threads', '/channels/501/messages']);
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
  assert.equal(await reply(), 'yes @lee :ok:');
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

test('a post goes one way only, also for Discord, where reading and posting share an address', async () => {
  const ways: string[] = [];
  const reach = reachFetch('Discord', isDiscordPost, () => {}, { fetch: (async (_: string, o: any) => (ways.push(`fetch ${o.method}`), Promise.reject(new Error('no')))) as any, curl: async (_, o) => (ways.push(`curl ${o?.method}`), new Response('{}')), waitMs: 50 });
  await assert.rejects(reach('https://discord.com/x', { method: 'POST' }));
  await reach('https://discord.com/x', { method: 'GET' });
  await reach('https://discord.com/x', { method: 'POST' });
  assert.deepEqual(ways, ['fetch POST', 'fetch GET', 'curl GET', 'curl POST']);
});

const BOT = '123456:abcdefghij-klmnopqrst_uv';
const ME = { id: 1, is_bot: true, username: 'my_bot' };
const telegram = (answers: Record<string, unknown>) => {
  const wrapped = Object.fromEntries(Object.entries({ getMe: ME, getWebhookInfo: { url: '' }, ...answers }).map(([k, v]) => [`/${k}`, (a: Asked) => {
    const x: any = typeof v === 'function' ? (v as Answer)(a) : v;
    return x instanceof Error || x?.status ? x : { ok: true, result: x };
  }]));
  return web(`https://api.telegram.org/bot${BOT}`, wrapped);
};
const KIM = { id: 13, first_name: 'Kim', last_name: 'Lee', username: 'kim' };
const GROUP = { id: -77, type: 'supergroup', title: 'Team' };
let last = 0;
const update = (message: any) => ({ update_id: ++last, message: { from: KIM, chat: { id: 13, type: 'private', first_name: 'Kim' }, ...message } });

test('Telegram: chats are those where something happened, and a bot that others read is refused', async () => {
  const { get } = telegram({
    getUpdates: [update({ text: '/start' }), update({ chat: GROUP, text: '/start', from: { id: 14, first_name: 'Sam' } }), { update_id: ++last, my_chat_member: { chat: { id: -78, type: 'group', title: 'Old' }, new_chat_member: { status: 'member' } } }, { update_id: ++last, my_chat_member: { chat: { id: -78, title: 'Old' }, new_chat_member: { status: 'kicked' } } }],
    getChat: KIM, getChatAdministrators: [{ user: KIM }, { user: { id: 9, is_bot: true, first_name: 'B' } }],
  });
  const api = new Telegram(BOT, get);
  assert.deepEqual(await api.channels(), [{ id: '13', name: 'Kim, only with the bot' }, { id: '-77', name: 'Team' }]);
  assert.deepEqual([await api.members('13'), await api.members('-77')], [[{ id: '13', name: 'Kim Lee (kim)' }], [{ id: '13', name: 'Kim Lee (kim)' }, { id: '14', name: 'Sam' }]]);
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
    update({ chat: GROUP, text: 'yes' }), update({ ...to(5), text: 'to another question' }), update({ ...to(6), text: 'someone else', from: { id: 14 } }),
    update({ ...to(6), chat: { id: 13 }, text: 'another chat' }), update({ ...to(6), text: 'an app', via_bot: { id: 3 } }),
  ];
  assert.equal(await reply(), undefined);
  all.push(update({ ...to(6), text: ' 2 ' }));
  assert.equal(await reply(), '2');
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
  assert.equal(await api.replyBy('13', '13', '1', '129'), 'm129', 'the newest arrives although there are more than one page');
  assert.equal(from, 50, 'and the last ones are left');
  assert.equal(await api.replyBy('13', '13', '1', '129'), 'm129');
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

test('a place names a messenger that is known, and one from before is in Slack', () => {
  const place = { channel: 'C1', name: 'builds', person: 'U1', personName: 'Kim' };
  assert.equal(cleanPlace(place)?.on, 'slack');
  assert.equal(cleanPlace({ ...place, on: 'discord' }), undefined, 'these are no ids of Discord');
  assert.equal(cleanPlace({ ...place, on: 'constructor' as any }), undefined);
  assert.ok(cleanPlace({ ...place, on: 'discord', channel: '123456789012345678', person: '123456789012345679' }));
  assert.ok(cleanPlace({ ...place, on: 'telegram', channel: '-1001234567890', person: '13' }));
  const kept: Record<string, unknown> = { [ASK_PLACES]: { a: place, b: 'off', c: { ...place, person: '' } } };
  assert.deepEqual(allPlaces({ recall: <T>(key: string) => kept[key] as T }), { a: { on: 'slack', ...place }, b: 'off' });
});

test('the page connects Discord by its own steps, and the token goes only to the extension', async (t) => {
  const kept = new Map<string, string>();
  const secrets = { get: async (k: string) => kept.get(k), store: async (k: string, v: string) => void kept.set(k, v), delete: async (k: string) => void kept.delete(k) };
  const log: string[] = [];
  const urls: string[] = [];
  const account = new DiscordSignIn(secrets, (x) => log.push(x), { get: discord({}).get });
  const h = messengersHandlers({ messengers: { discord: account }, openUrl: async (url: string) => void urls.push(url), changed: () => {} } as unknown as HubContext);
  const p = await openHub('connectors', {
    'runs.places': () => ({ copy: true, last: 'copy' }), 'hub.confirm': () => true, ...h,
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
  assert.match(p.text('.kinds'), /Connected to Antiphon\..*Where to ask me/);
  await click('discord.invite');
  assert.deepEqual(urls.map((u) => new URL(u).pathname), ['/developers/applications', '/oauth2/authorize']);
  assert.ok(kept.has('antiphon.discord') && !log.join().includes(TOKEN) && !p.text('body').includes(TOKEN));
  await click('discord.disconnect');
  assert.equal(kept.size, 0);
  await assert.rejects(async () => h['messengers.channels']({ on: 'discord' }), /Discord is not connected/);
  assert.throws(() => h['messengers.newApp']({ on: 'constructor' as any }), /unknown messenger/);
});
