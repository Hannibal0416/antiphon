import { DAY, EVERY, LIMITS, type AutoStart, type ChannelSettings, type ConnectorSettings, type GitHubSettings, type InboxView, type ListedConnector } from '@antiphon/shared/inbox/api';
import { channelName, MESSENGERS, type Channel, type MessengerId, type Person } from '@antiphon/shared/messengers/api';
import type { RemoteView } from '@antiphon/shared/remote/api';
import { appName, has } from '../app';
import { loadPhone, PHONE, phoneEntry, phonePart, usePhone } from './phonePart';
import { button, make } from '../elements';
import { choicesOf, IDS, inviteButton, WORDS, withChosen, type Connected } from './messengers';
import { attempt, goTo, showProblem, type Page } from './page';
import { call } from './rpc';
import { head, keepFocus, keyed, NEW, Split } from './split';
import { field, select, textInput, toggle } from './workflows/parts';

const WHAT: Record<GitHubSettings['what'], string> = { issues: 'Issues', pulls: 'Pull requests', both: 'Issues and pull requests' };
const REFRESH_MS = 60_000;
const LOOK_AGAIN_MS = 4000;
/** Longer than each step in the extension may take together. */
const CONNECT_MS = 65_000;

/** Stops or resumes all of them. */
const tools = make('div', 'watching');
const split = new Split({
  what: 'connectors',
  tools,
  show: (id) => (id === NEW ? newConnector(data!) : id === CHAT ? yourChat() : id === PHONE ? phonePart() : connector(data!.connectors.find((c) => c.id === id)!)),
});
let data: InboxView | undefined;
/** In place of the id of a connector: the chat in which the user talks to their agent. */
const CHAT = 'chat';
let remote: RemoteView = { screenshots: false };
/** That chat, while it is being chosen. */
let chat: (Spot & { on: MessengerId; busy?: boolean; problem?: string }) | undefined;
/** What starting workflows by itself is being changed to. */
let autoEdit: { id: string; settings: ConnectorSettings } | undefined;
/** A place in a messenger, and who the user is there. */
interface Spot {
  channel: string;
  name: string;
  person?: string;
  personName?: string;
}
/** The connector that is being made or changed. */
let form: { id?: string; settings: ConnectorSettings; backlog: boolean; more?: boolean } | undefined;
/** Undefined while they are not known. */
let channels: Channel[] | undefined;
/** Who is in the chosen one, if the user has to say who they are. */
let people: Person[] | undefined;
/** There is no other one than the chat with the agent. */
let onlyChat = false;
let lookingAgain = 0;
/** How a chat gets into the list is only told on request. */
let help = false;
/** Workflows start by themselves in a copy of the project, or in its folder if the user turned worktrees off. */
let canCopy = false;
let noWorktrees = false;
/** A messenger that is being connected: how to get a token is shown. */
let connecting: { on: MessengerId; token: string; busy?: boolean; problem?: string } | undefined;
const checking = new Set<string>();
/** What is wanted once it can be done: a connector to change, or a new one for a channel, which needs a messenger first. */
let wanted: { id: string } | { assistant?: string; workflow?: string; on?: MessengerId; shown?: boolean } | undefined;

/** Shows this page with the form for it. */
export function openConnector(what: NonNullable<typeof wanted>): void {
  wanted = what;
  goTo('connectors');
  if (data) openWanted();
}

function openWanted(): void {
  if (!wanted || !data) return;
  if ('id' in wanted) {
    const { id } = wanted;
    wanted = undefined;
    const c = data.connectors.find((x) => x.id === id);
    if (c) openForm({ id, settings: settingsOf(c), backlog: false });
    return;
  }
  const { assistant, workflow, on = IDS.find((x) => connected()[x]) } = wanted;
  if (!on || !connected()[on]) {
    // The form comes once it is connected. Only opened once, so that the user can look at something else meanwhile.
    if (wanted.shown) return;
    wanted.shown = true;
    form = chat = undefined;
    if (on) connecting = { on, token: '' };
    split.open(NEW);
    return draw();
  }
  wanted = undefined;
  openForm({ settings: { ...channelOf(on), ...(assistant && { assistant }), ...(workflow && { workflow }) }, backlog: false });
}

const connected = (): Connected => data?.connected ?? {};
const channelOf = (kind: MessengerId): ChannelSettings => ({ kind, channel: '', name: '', word: '', every: 1 });

/** Every place that work can come from, and the ones that are set up. */
export const connectorsPage: Page = {
  id: 'connectors',
  title: 'Connectors',
  about: `Talk to your agent from your phone, ${has('phone') ? 'with a page of its own or a chat app' : 'in a chat app'}, and bring in issues and pull requests from GitHub.`,
  add: {
    label: 'New connector',
    run() {
      form = chat = connecting = wanted = undefined;
      split.open(NEW);
    },
  },
  open(root) {
    split.mount(root);
    usePhone(draw, () => !root.hidden && split.key === PHONE);
    void load();
    // The chat is for all windows, so another one may have changed it.
    window.addEventListener('focus', () => !root.hidden && void load());
    // "3 min ago" gets old.
    window.setInterval(() => !root.hidden && data && draw(), REFRESH_MS);
  },
  select: (id) => split.open(id),
  changed(topic) {
    if (topic === 'inbox' || topic === 'assistants' || topic === 'preferences') void load();
    if (topic === 'phone') void loadPhone().catch(() => {});
  },
};

async function load(): Promise<void> {
  try {
    const [view, places, talk] = await Promise.all([call('inbox.list'), call('runs.places'), call('remote.read'), loadPhone()]);
    data = view;
    remote = talk;
    canCopy = places.copy;
    noWorktrees = !!places.noWorktrees;
  } catch (err) {
    return showProblem('Could not read the connectors', err);
  }
  draw();
  openWanted();
}

async function act(problem: string, work: () => Promise<unknown>): Promise<void> {
  await attempt(problem, work);
  await load();
}

function redraw(change: () => void): void {
  change();
  draw();
}

function draw(): void {
  if (!data) return;
  const { paused } = data;
  const any = data.connectors.some((c) => c.active);
  keepFocus(tools, () =>
    tools.replaceChildren(
      ...(any
        ? [
            make('span', paused ? 'warn' : 'dim', paused ? 'All are paused' : `Read while ${appName} is open`),
            keyed(
              button(paused ? 'Resume' : 'Pause All', paused ? '' : 'secondary', () => void act(paused ? 'Could not resume' : 'Could not pause', () => call('inbox.setPaused', { paused: !paused }))),
              'paused',
            ),
          ]
        : []),
    ),
  );
  const { place } = remote;
  if ((!place && split.key === CHAT) || (split.key !== PHONE && !place && !data.connectors.length)) split.open(NEW);
  split.draw([
    ...(place
      ? [
          {
            key: 'chat',
            entries: [
              {
                key: CHAT,
                name: `${MESSENGERS[place.on]}: ${channelName(place.on, place.name)}`,
                about: 'You talk to your agent here',
                ...(!connected()[place.on] && { badge: make('span', 'warn', 'Not connected') }),
              },
            ],
          },
        ]
      : []),
    {
      key: 'all',
      entries: data.connectors.map((c) => ({
        key: c.id,
        name: nameOf(c),
        about: c.active && paused ? 'Paused' : c.active ? aboutOf(c).filter(Boolean).join(' · ') : 'Inactive',
        off: !c.active || paused,
        ...(c.active && c.problem && { badge: make('span', 'warn', 'Problem') }),
      })),
    },
    ...(has('phone') ? [{ key: 'phone', entries: [phoneEntry()] }] : []),
  ]);
}

function newConnector(view: InboxView): HTMLElement[] {
  if (chat) return [head(`Chat from ${MESSENGERS[chat.on]}`, '', []), chatForm(chat)];
  if (form && !form.id) return [head(titleOf(form.settings), '', []), formOf(form)];
  const kinds = make('div', 'kinds');
  const channel = wanted && !('id' in wanted) && wanted;
  kinds.append(...(channel ? [] : [github(view)]), ...IDS.filter((id) => !channel || !channel.on || channel.on === id).map((id) => messenger(id, connected()[id])));
  const whatFor = channel && (channel.assistant ? `in which people can ask ${channel.assistant}` : `in which your messages start /${channel.workflow}`);
  return [head('New connector', whatFor ? `Connect a chat app first. Then choose the channel ${whatFor}.` : 'Talk to your agent from a chat app, or bring in work from GitHub.', []), kinds];
}

const titleOf = (s: ConnectorSettings) => (s.kind === 'github' ? 'GitHub' : s.workflow ? `A channel for /${s.workflow}` : s.assistant ? `A channel for ${s.assistant}` : MESSENGERS[s.kind]);

// ---- the kinds there are

function kind(name: string, about: string, state: string, ...rest: HTMLElement[]): HTMLElement {
  const el = make('section', 'kind box');
  el.append(make('strong', '', name), make('p', '', about), make('p', 'dim', state), ...rest);
  return el;
}

function bar(...buttons: HTMLElement[]): HTMLElement {
  const el = make('div', 'toolbar');
  el.append(...buttons);
  return el;
}

const github = (view: InboxView) =>
  kind(
    'GitHub',
    'New issues and pull requests of a repository.',
    'Uses the sign-in of the gh program.',
    bar(
      keyed(
        button('Add', '', () => openForm({ settings: { kind: 'github', repo: view.repo, what: 'issues', label: '', every: 5 }, backlog: false })),
        'add.github',
      ),
    ),
  );

const TALK = 'Write to your agent from your phone, and get its answers there.';
const PLACES: Record<MessengerId, { token: string; app: string; steps: string[]; leaves: string }> = {
  slack: {
    token: 'xoxb-…',
    app: 'Create Slack app',
    steps: [
      'Create the Slack app. Its rights are filled in: it can read the channels it is invited to, with their files for voice messages, and post answers there. Your company may have to approve it.',
      'Slack then shows the credentials of the app. Copy the Bot token, which starts with xoxb-. If you closed that, open Install App on the page of the app. You need nothing else there.',
      `Paste it below and press Connect. It is kept in the secret storage of ${appName}.`,
      'In Slack, invite the app to a channel: /invite @Antiphon Inbox',
    ],
    leaves: 'To remove the app itself, delete it in Slack.',
  },
  discord: {
    token: 'The token of the bot',
    app: 'Open Discord’s developer page',
    steps: [
      'On Discord’s developer page, press New Application and give it a name, such as Antiphon.',
      'Open Bot there. Switch on Message Content Intent, or messages arrive without their text, and save.',
      `On the same page, press Reset Token and copy the token. Paste it below and press Connect. It is kept in the secret storage of ${appName}.`,
      'Then press Add to a server. The bot may see channels, write and send voice messages in them, and read what is written there.',
    ],
    leaves: 'To remove the bot itself, delete its application on Discord’s developer page.',
  },
  telegram: {
    token: '123456:ABC…',
    app: 'Open BotFather',
    steps: [
      'Open BotFather in Telegram and send it /newbot. It asks for a name, and for a user name that ends in “bot”.',
      `Copy the token that it sends you. Paste it below and press Connect. It is kept in the secret storage of ${appName}.`,
      'Then press Open the bot, and Start in Telegram.',
    ],
    leaves: 'To remove the bot itself, send /deletebot to BotFather.',
  },
};

function messenger(on: MessengerId, team: string | undefined): HTMLElement {
  const { token, app, steps } = PLACES[on];
  const name = MESSENGERS[on];
  if (team) {
    const here = remote.place?.on === on && remote.place;
    const talk = here
      ? keyed(
          button('Open', '', () => split.open(CHAT)),
          `chat.${on}`,
        )
      : keyed(
          button('Set up the chat', '', () => openChat(on)),
          `chat.${on}`,
        );
    const buttons = [
      talk,
      ...inviteButton(on, 'secondary', `${on}.invite`),
      keyed(
        button('Disconnect…', 'secondary', () => void disconnect(on)),
        `${on}.disconnect`,
      ),
    ];
    return kind(name, TALK, `Connected to ${team}.${here ? ` You talk to your agent in ${channelName(on, here.name)}.` : ''}`, bar(...buttons));
  }
  if (connecting?.on !== on)
    return kind(
      name,
      TALK,
      'Not connected.',
      bar(
        keyed(
          button('Connect…', '', () => redraw(() => (connecting = { on, token: '' }))),
          `${on}.steps`,
        ),
      ),
    );
  const c = connecting;
  const list = make('ol', '');
  list.append(...steps.map((text) => make('li', '', text)));
  const create = keyed(
    button(app, 'secondary', () => void attempt(`Could not open ${name}`, () => call('messengers.newApp', { on }))),
    `${on}.newApp`,
  );
  const box = textInput(`${on}.token`, c.token, token, (v) => (c.token = v));
  box.type = 'password';
  box.addEventListener('keydown', (e) => e.key === 'Enter' && void connect(c));
  const go = keyed(
    button(c.busy ? 'Connecting…' : 'Connect', '', () => void connect(c)),
    `${on}.connect`,
  );
  go.disabled = !!c.busy;
  const cancel = keyed(
    button('Cancel', 'secondary', () => redraw(() => (connecting = wanted = undefined))),
    `${on}.cancel`,
  );
  return kind(name, TALK, 'Not connected.', list, field('Bot token', box), ...(c.problem ? [make('p', 'note error', c.problem)] : []), bar(go, create, cancel));
}

async function connect(c: NonNullable<typeof connecting>): Promise<void> {
  if (c.busy) return;
  if (!c.token.trim()) return redraw(() => (c.problem = 'Paste the token first.'));
  let done = false;
  redraw(() => ((c.busy = true), (c.problem = '')));
  try {
    let timer = 0;
    const late = new Promise<never>((_, no) => (timer = window.setTimeout(() => no(new Error('the extension did not answer. Press Cmd+R and try again')), CONNECT_MS)));
    await Promise.race([call('messengers.connect', { on: c.on, token: c.token }), late]).finally(() => clearTimeout(timer));
    if (connecting === c) {
      connecting = undefined;
      done = true;
    }
  } catch (err) {
    c.problem = `Could not connect ${MESSENGERS[c.on]}: ${(err as Error).message}`;
  }
  redraw(() => (c.busy = false));
  await load();
  // The next step comes by itself, unless the user connected it for something else or looks at another page.
  if (done && !form && !wanted && split.key === NEW && !(remote.place && connected()[remote.place.on])) openChat(c.on);
}

async function disconnect(on: MessengerId): Promise<void> {
  const name = MESSENGERS[on];
  await act(`Could not disconnect ${name}`, async () => {
    const detail = `The token is deleted here, for all projects. You can no longer talk to your agent there, and workflows no longer ask there. Channels you set up stay, but bring in nothing. ${PLACES[on].leaves}`;
    if (await call('hub.confirm', { message: `Disconnect ${name}?`, detail, action: 'Disconnect' })) await call('messengers.disconnect', { on });
  });
}

// ---- the chat with the agent

function openChat(on: MessengerId): void {
  const now = remote.place;
  chat = now?.on === on ? { on, channel: now.channel, name: now.name, person: now.person, personName: now.personName } : { on, channel: '', name: '' };
  form = undefined;
  help = false;
  split.open(NEW);
  void loadChannels(on, chat);
}

const WRITE = 'Write to the bot as you write in the panel. Your agent answers there, in a chat of this project.';
const WORKS = `Works while ${appName} is open. Permissions are still given only there.`;

function chatForm(c: NonNullable<typeof chat>): HTMLElement {
  const el = make('div', 'connectorForm');
  const same = clashes(c);
  const now = remote.place;
  const go = keyed(
    button(c.busy ? 'Starting…' : 'Start chatting', '', () => void startChat(c)),
    'chat.start',
  );
  go.disabled = !!c.busy || !c.channel || !c.person;
  el.append(
    ...spotFields(c.on, c),
    make('p', '', WRITE),
    ...(same.length ? [make('p', 'note', `${same.map(nameOf).join(' and ')} reads this chat too. A chat has one job, so Start chatting makes that connector inactive.`)] : []),
    ...(now && (now.on !== c.on || now.channel !== c.channel)
      ? [make('p', 'note', `You talk to your agent in ${channelName(now.on, now.name)} on ${MESSENGERS[now.on]} now. This chat takes its place, in all windows.`)]
      : []),
    ...(isPrivate(c)
      ? []
      : [
          make(
            'p',
            'note',
            `Everybody in this ${WORDS[c.on].channel} sees your agent’s answers, what your workflows do and the names of your chats. ${c.on === 'telegram' ? 'Your own chat with the bot' : 'A private channel with only you and the bot'} is the better place.`,
          ),
        ]),
    ...(c.problem ? [make('p', 'note error', c.problem)] : []),
    make('p', 'hint', WORKS),
    bar(
      go,
      keyed(
        button('Cancel', 'secondary', () => redraw(() => (chat = undefined))),
        'chat.cancel',
      ),
    ),
  );
  return el;
}

/** Nobody else reads along. Only Telegram says so: a chat with a number below 0 is a group. Nothing is said before one is chosen. */
const isPrivate = (c: Spot & { on: MessengerId }) => !c.channel || (c.on === 'telegram' && !c.channel.startsWith('-'));

/** Connectors that read the same chat. */
const clashes = (c: Spot & { on: MessengerId }) => (c.channel ? data!.connectors.filter((x) => x.active && x.kind === c.on && x.channel === c.channel) : []);

async function startChat(c: NonNullable<typeof chat>): Promise<void> {
  const { on, channel, name, person, personName } = c;
  if (c.busy || !channel || !person) return;
  redraw(() => ((c.busy = true), (c.problem = undefined)));
  try {
    await call('remote.start', { place: { on, channel, name, person, personName: personName ?? '' }, off: clashes(c).map((x) => x.id) });
    if (chat === c) chat = undefined;
  } catch (err) {
    c.problem = `The bot could not write there: ${(err as Error).message}`;
  }
  c.busy = false;
  await load();
  if (!chat && remote.place) split.open(CHAT);
}

function yourChat(): HTMLElement[] {
  const p = remote.place!;
  const name = MESSENGERS[p.on];
  const change = keyed(
    button('Change', 'secondary', () => openChat(p.on)),
    'chat.change',
  );
  const stop = keyed(
    button('Stop', 'secondary', () => void act('Could not stop it', () => call('remote.stop'))),
    'chat.stop',
  );
  const missing = !connected()[p.on];
  const el = make('div', 'connectorForm');
  const slash = p.on === 'telegram' ? '/' : '';
  el.append(
    ...(missing ? [make('p', 'note error', `${name} is not connected, so nothing is read there. Connect it with New connector.`)] : []),
    make('p', '', `${WRITE} With several chats open, it asks which one you mean.`),
    make('p', '', `${slash}status sends a picture of what your workflows do, and ${slash}help lists the rest.`),
    remote.noScreenshots
      ? make('p', 'hint', `This ${appName} window is connected to another computer, so there is no ${slash}screenshot from it.`)
      : toggle(
          'chat.screenshots',
          'Allow screenshots',
          `${slash}screenshot then sends a picture of the ${appName} window. Everything visible in it, such as code, terminals and passwords, is sent to ${name} and kept there. Everybody in the chat sees it, so a private chat is the better place.`,
          remote.screenshots,
          (on) => void allowScreenshots(on),
        ),
    ...(askedMac
      ? [make('p', 'note', `macOS has to allow it too: switch ${appName} on in System Settings, under Privacy & Security, Screen & System Audio Recording. Then quit ${appName} and open it again.`)]
      : []),
    make('p', 'hint', WORKS),
  );
  return [head(`Chat from ${name}`, p.on === 'telegram' && !p.channel.startsWith('-') ? p.name : `${p.personName} in ${channelName(p.on, p.name)}`, [change, stop]), el];
}

/** macOS doesn't let VS Code record the screen yet. */
let askedMac = false;

async function allowScreenshots(on: boolean): Promise<void> {
  await act('Could not change it', async () => {
    askedMac = !(await call('remote.allowScreenshots', { on }));
  });
}

// ---- where in a messenger

/** The chat, and who the user is there if that isn't clear. */
function spotFields(on: MessengerId, spot: Spot, forMe = true): HTMLElement[] {
  const words = WORDS[on];
  const all = withChosen(channels, spot.channel, spot.name);
  const none = !channels
    ? 'Loading…'
    : !connected()[on]
      ? `${MESSENGERS[on]} is not connected`
      : channels.length
        ? `Choose a ${words.channel}`
        : onlyChat
          ? `No other ${words.channel} yet`
          : words.none;
  const choice = select('form.channel', [['', none], ...all.map((c): [string, string] => [c.id, channelName(on, c.name)])], spot.channel, (id) => {
    Object.assign(spot, { channel: id, name: all.find((c) => c.id === id)?.name ?? '' });
    if (!forMe) return draw();
    delete spot.person;
    delete spot.personName;
    void loadPeople(on, spot);
  });
  const field1 = field(words.channel === 'chat' ? (forMe ? 'Your chat' : 'Chat') : 'Channel', choice);
  if (help || channels?.length === 0) {
    field1.append(
      make('span', 'hint', [words.which, words.reads].filter(Boolean).join(' ')),
      keyed(
        button('Look again', 'link', () => void loadChannels(on, spot, forMe)),
        'form.again',
      ),
      ...inviteButton(on, 'link', 'form.invite'),
    );
  } else {
    field1.append(
      keyed(
        button(words.channel === 'chat' ? 'Chat not listed?' : 'Channel not listed?', 'link', () => redraw(() => (help = true))),
        'form.help',
      ),
    );
    // In a private chat with the bot nothing is needed for that.
    if (words.reads && spot.channel.startsWith('-')) field1.append(make('span', 'hint', words.reads));
  }
  if (!forMe || !spot.channel) return [field1];
  // Alone with the bot, it is clear who that is.
  if (people?.length === 1 && spot.person === people[0].id) return [field1];
  const everyone = withChosen(people, spot.person ?? '', spot.personName ?? '');
  const who = select('form.person', [['', people ? 'Choose yourself' : 'Loading…'], ...everyone.map((p): [string, string] => [p.id, p.name])], spot.person ?? '', (id) =>
    redraw(() => Object.assign(spot, { person: id, personName: everyone.find((p) => p.id === id)?.name ?? '' })),
  );
  const you = field('Who you are there', who, `Only messages of this person count.${on === 'slack' ? '' : ' Not in the list? Write something there and look again.'}`);
  you.append(
    keyed(
      button('Look again', 'link', () => void loadPeople(on, spot)),
      'form.people',
    ),
  );
  return [field1, you];
}

/** It is still the one that is shown. */
const isOpen = (spot: Spot) => chat === spot || form?.settings === spot;

async function loadChannels(on: MessengerId, spot: Spot, forMe = true, again = false): Promise<void> {
  if (!again) redraw(() => (channels = undefined));
  const found = connected()[on] && (await attempt('Could not read the channels', () => call('messengers.channels', { on })));
  // Another one may have been chosen meanwhile.
  if (!isOpen(spot)) return;
  // Where the user talks to their agent can't have another job too.
  const taken = chat !== spot && remote.place?.on === on ? remote.place.channel : '';
  channels = (found || []).filter((c) => c.id !== taken);
  onlyChat = !channels.length && !!taken && !!found && found.length > 0;
  // Such as when the user still has to press Start in Telegram: it shows up by itself then.
  window.clearTimeout(lookingAgain);
  if (found && !channels.length && !onlyChat) lookingAgain = window.setTimeout(() => isOpen(spot) && channels?.length === 0 && void loadChannels(on, spot, forMe, true), LOOK_AGAIN_MS);
  if (!spot.channel && channels.length === 1) Object.assign(spot, { channel: channels[0].id, name: channels[0].name });
  if (forMe && spot.channel) return loadPeople(on, spot);
  draw();
}

async function loadPeople(on: MessengerId, spot: Spot): Promise<void> {
  redraw(() => (people = undefined));
  const { channel } = spot;
  if (!channel) return;
  const found = await attempt('Could not read who is there', () => call('messengers.members', { on, channel }));
  if (!isOpen(spot) || spot.channel !== channel) return;
  people = found ?? [];
  if (!spot.person && people.length === 1) Object.assign(spot, { person: people[0].id, personName: people[0].name });
  draw();
}

// ---- the ones that are set up

export const nameOf = (c: ConnectorSettings): string => (c.kind === 'github' ? `GitHub: ${c.repo}` : `${MESSENGERS[c.kind]}: ${channelName(c.kind, c.name)}`);
const aboutOf = (c: ConnectorSettings) =>
  c.kind === 'github'
    ? [WHAT[c.what], c.label && `label “${c.label}”`]
    : c.workflow
      ? [`Your messages start /${c.workflow}`]
      : [c.word ? `messages with “${c.word}”` : 'All messages', c.assistant && `${c.assistant} answers${c.anyone ? ' anyone' : ''}`];

function connector(c: ListedConnector): HTMLElement[] {
  if (form?.id === c.id) return [head(nameOf(c), '', []), formOf(form)];
  const active = make('label', 'switch');
  const box = keyed(make('input', ''), `active.${c.id}`);
  box.type = 'checkbox';
  box.setAttribute('role', 'switch');
  box.checked = c.active;
  box.addEventListener('change', () => void act('Could not switch it', () => call('inbox.setActive', { id: c.id, active: box.checked })));
  active.append(box, c.active ? 'Active' : 'Inactive');
  const check = keyed(
    button('Check now', 'secondary', () => void checkNow(c.id)),
    `check.${c.id}`,
  );
  check.disabled = checking.has(c.id);
  const change = keyed(
    button('Edit', '', () => openForm({ id: c.id, settings: settingsOf(c), backlog: false })),
    `edit.${c.id}`,
  );
  const rare = [
    keyed(
      button('Delete…', 'secondary', () => void removeConnector(c)),
      `delete.${c.id}`,
    ),
  ];
  const when = !c.active || data?.paused ? 'Not checked, and nothing is sorted' : checking.has(c.id) ? 'Checking…' : c.checked ? `Checked ${ago(c.checked)}` : 'Not checked yet';
  const parts = [head(nameOf(c), [...aboutOf(c), everyText(c.every), when].filter(Boolean).join(' · '), [change, ...(c.active && !data?.paused ? [check] : [])], rare), active];
  if (c.problem) parts.push(make('p', 'note error', c.problem));
  parts.push(...autoPart(c));
  parts.push(
    bar(
      keyed(
        button('Open Inbox', 'secondary', () => goTo('inbox')),
        'inbox',
      ),
    ),
  );
  return parts;
}

function autoText({ workflows, from, limit }: AutoStart, starts: number[] = []): string {
  const recent = starts.filter((at) => Date.now() - at < DAY).length;
  return `Starts ${workflows.map((w) => `/${w}`).join(', ')} by itself, for ${from === 'team' ? 'your team' : 'anyone'} · ${recent} of ${limit} in 24 hours`;
}

/** What it may start by itself is decided here, once there is a connector, and not while setting it up. */
function autoPart(c: ListedConnector): HTMLElement[] {
  if (c.kind !== 'github' && (c.assistant || c.workflow)) return [];
  const edit = autoEdit?.id === c.id ? autoEdit : undefined;
  if (!edit && !c.auto && !data?.workflows.length) return [];
  const save = (settings: ConnectorSettings) =>
    act('Could not save it', async () => {
      await call('inbox.saveConnector', { id: c.id, settings });
      autoEdit = undefined;
    });
  const change = () => redraw(() => (autoEdit = { id: c.id, settings: { ...settingsOf(c), auto: c.auto ? structuredClone(c.auto) : { workflows: [], from: 'team', limit: 3 } } }));
  const start = toggle('form.auto', 'Start workflows by itself', noWorktrees ? AUTO_IN_FOLDER : canCopy ? AUTO : NO_COPY, !!c.auto || !!edit, (on) => {
    if (on) return change();
    if (c.auto) return void save({ ...settingsOf(c), auto: undefined });
    redraw(() => (autoEdit = undefined));
  });
  if (!edit && !c.auto && !canCopy && !noWorktrees) start.querySelector('input')!.disabled = true;
  if (!edit) return [start, ...(c.auto ? [make('p', '', autoText(c.auto, c.starts)), bar(keyed(button('Change', 'secondary', change), 'auto.change'))] : [])];
  return [
    start,
    ...autoFields(edit.settings),
    bar(
      keyed(
        button('Save', '', () => void save(edit.settings)),
        'auto.save',
      ),
      keyed(
        button('Cancel', 'secondary', () => redraw(() => (autoEdit = undefined))),
        'auto.cancel',
      ),
    ),
  ];
}

const settingsOf = (c: ListedConnector): ConnectorSettings => ({ ...ownSettings(c), ...(c.auto && { auto: structuredClone(c.auto) }) });
const ownSettings = (c: ListedConnector): ConnectorSettings =>
  c.kind === 'github'
    ? { kind: c.kind, repo: c.repo, what: c.what, label: c.label, every: c.every }
    : {
        kind: c.kind,
        channel: c.channel,
        name: c.name,
        word: c.word,
        every: c.every,
        ...(c.workflow && { workflow: c.workflow, person: c.person, personName: c.personName }),
        ...(c.assistant && { assistant: c.assistant, ...(c.anyone && { anyone: true }) }),
      };

async function checkNow(id: string): Promise<void> {
  redraw(() => checking.add(id));
  await attempt('Could not check it', () => call('inbox.check', { id }));
  checking.delete(id);
  await load();
}

async function removeConnector(c: ListedConnector): Promise<void> {
  await act('Could not delete it', async () => {
    const detail = 'What came in from it is removed from the inbox too. Nothing changes where it came from. To only pause it, make it inactive.';
    if (await call('hub.confirm', { message: `Delete the connector ${nameOf(c)}?`, detail, action: 'Delete' })) await call('inbox.removeConnector', { id: c.id });
  });
}

// ---- making and changing one

function openForm(f: NonNullable<typeof form>): void {
  form = f;
  chat = autoEdit = undefined;
  help = false;
  split.open(f.id ?? NEW);
  document.querySelector<HTMLElement>('.page-connectors [data-key^="form."]')?.focus();
  if (f.settings.kind !== 'github') void loadChannels(f.settings.kind, f.settings, !!f.settings.workflow);
}

const PRIVACY = {
  github:
    'Uses the GitHub sign-in of the gh program and only reads. Your agent for background work, or the one you talk to, sorts each item, which uses a little of its limits. Claude uses a small model for it.',
  channel:
    'Each message is sent to your agent for background work, or the one you talk to, which sorts it and uses a little of its limits. Claude uses a small model for it. Choose channels whose messages may go there.',
};

const ANSWERS =
  'Each message there is a question to the assistant, which looks into the project for an answer and uses the limits of its agent, at most 30 times in 24 hours. The answer waits in the Inbox until you send it.';

const STARTS = `Each message that you write there starts the workflow in a copy of the project, or in the project folder if git worktrees are off under Preferences, one run for each message. It asks you in the channel if something is unclear, and posts its result there. Messages of others start nothing. Permissions are still given only in ${appName}. This is kept for you and this project, and doesn’t go along when you share the workflow.`;

/** Kept in `form`, so drawing again loses nothing. */
function formOf(f: NonNullable<typeof form>): HTMLElement {
  const { settings: s } = f;
  const el = make('div', 'connectorForm');
  const row = make('div', 'row');
  row.append(...(s.kind === 'github' ? githubFields(s) : channelFields(s, f)));
  const save = async () => {
    const { id, backlog } = f;
    const done = await attempt('Could not save the connector', async () => {
      await call('inbox.saveConnector', { id, settings: s, ...(backlog && { backlog }) });
      return true;
    });
    const before = new Set(data?.connectors.map((c) => c.id));
    if (done) form = undefined;
    await load();
    const made = done && !id && data?.connectors.find((c) => !before.has(c.id));
    if (made) split.open(made.id);
  };
  el.append(row);
  const rare = rareFields(s, f);
  if (rare.length) {
    const more = make('details', '');
    more.open = !!f.more;
    more.addEventListener('toggle', () => (f.more = more.open));
    const inside = make('div', 'row');
    inside.append(...rare);
    more.append(keyed(make('summary', '', 'More options'), 'form.more'), inside);
    el.append(more);
  }
  el.append(
    make('p', 'hint', s.kind === 'github' ? PRIVACY.github : s.workflow ? STARTS : s.assistant ? ANSWERS : PRIVACY.channel),
    ...(s.kind !== 'github' && s.workflow && !canCopy && !noWorktrees ? [make('p', 'note', NO_COPY)] : []),
    bar(
      keyed(
        button(f.id ? 'Save' : 'Add', '', () => void save()),
        'form.save',
      ),
      keyed(
        button('Cancel', 'secondary', () => redraw(() => (form = undefined))),
        'form.cancel',
      ),
    ),
  );
  return el;
}

const NO_COPY = 'Needs a git repository with at least one commit, because this work is done in a copy of the project.';
const AUTO_IN_FOLDER = 'Works in the project folder, because git worktrees are off under Preferences. Each edit, command and everything else waits for your yes under Runs.';
const AUTO = 'Works in a copy of the project. It may edit there without asking; commands and everything else still wait for your yes under Runs.';

/** What the connector may start without asking. */
function autoFields(s: ConnectorSettings): HTMLElement[] {
  const names = data?.workflows ?? [];
  if (!s.auto) return [];
  const { auto } = s;
  const which = make('fieldset', 'autoFlows');
  which.append(make('legend', '', 'Only these, when triage chooses them'));
  // Also one that was renamed or deleted, to take it out.
  for (const name of new Set([...names, ...auto.workflows])) {
    const label = make('label', 'check');
    const box = keyed(make('input', ''), `form.auto.${name}`);
    box.type = 'checkbox';
    box.checked = auto.workflows.includes(name);
    box.addEventListener('change', () => (auto.workflows = box.checked ? [...auto.workflows, name] : auto.workflows.filter((w) => w !== name)));
    label.append(box, make('span', '', `/${name}${names.includes(name) ? '' : ' (not found)'}`));
    which.append(label);
  }
  const row = make('div', 'row');
  row.append(
    field(
      'For items from',
      select(
        'form.from',
        [
          ['team', 'My team'],
          ['anyone', s.kind === 'github' ? 'Anyone' : 'Anyone, also guests and apps'],
        ],
        auto.from,
        (v) => redraw(() => (auto.from = v as AutoStart['from'])),
      ),
      `Your team: ${s.kind === 'github' ? 'people with access to the repository' : WORDS[s.kind].team}.`,
    ),
    field(
      'At most in 24 hours',
      select(
        'form.limit',
        LIMITS.map((n) => [String(n), String(n)]),
        String(auto.limit),
        (v) => (auto.limit = Number(v)),
      ),
    ),
  );
  const parts: HTMLElement[] = [which, row];
  if (auto.from === 'anyone') parts.push(make('p', 'note', 'Anyone who can write there can then give your agents work and use up your limits. Their text may try to mislead an agent.'));
  return parts;
}

const githubFields = (s: GitHubSettings) => [
  field(
    'Repository',
    textInput('form.repo', s.repo, 'owner/name', (v) => (s.repo = v)),
  ),
  field(
    'Bring in',
    select('form.what', Object.entries(WHAT) as [string, string][], s.what, (v) => (s.what = v as GitHubSettings['what'])),
  ),
];

function channelFields(s: ChannelSettings, f: NonNullable<typeof form>): HTMLElement[] {
  const on = s.kind;
  // One that is there stays with its messenger: another one reads something else.
  const several = !f.id && IDS.filter((id) => connected()[id]).length > 1;
  const first = several
    ? [
        field(
          'In',
          select('form.on', choicesOf(connected()), on, (v) => void choose(v as MessengerId, s, f)),
        ),
      ]
    : [];
  return [...first, ...spotFields(on, s, !!s.workflow)];
}

/** What works well without a choice. */
function rareFields(s: ConnectorSettings, f: NonNullable<typeof form>): HTMLElement[] {
  const every = field(
    'Check',
    select(
      'form.every',
      EVERY.map((n) => [String(n), everyText(n)]),
      String(s.every),
      (v) => (s.every = Number(v)),
    ),
  );
  const old = toggle('form.backlog', 'Also bring in what is open now', 'The 20 newest. Otherwise only what is new from now on.', f.backlog, (on) => (f.backlog = on));
  if (s.kind === 'github')
    return [
      field(
        'Only with the label',
        textInput('form.label', s.label, 'Any', (v) => (s.label = v)),
      ),
      every,
      ...(f.id ? [] : [old]),
    ];
  if (s.workflow) return [];
  const word = field(
    'Only with the text',
    textInput('form.word', s.word, 'Any', (v) => (s.word = v)),
  );
  if (!s.assistant) return [word, every];
  const names = data?.assistants ?? [];
  // Also one that was deleted, to choose another.
  const who = select(
    'form.assistant',
    [...new Set([...names, s.assistant])].map((n): [string, string] => [n, names.includes(n) ? n : `${n} (not found)`]),
    s.assistant,
    (v) => (s.assistant = v),
  );
  const whom = select(
    'form.anyone',
    [
      ['', 'My team'],
      ['yes', 'Anyone who can write there'],
    ],
    s.anyone ? 'yes' : '',
    (v) => (v ? (s.anyone = true) : delete s.anyone),
  );
  return [...(f.id ? [field('Who answers', who)] : []), field('It answers', whom, `Your team: ${WORDS[s.kind].team}. You decide about the others in the Inbox.`), word, every];
}

/** The rest of what was filled in stays. */
function choose(on: MessengerId, s: ChannelSettings, f: NonNullable<typeof form>): void {
  if (!connected()[on]) {
    wanted = { on, assistant: s.assistant, workflow: s.workflow };
    return openWanted();
  }
  // Who the user is there is another id.
  const { person: _, personName: _name, ...rest } = s;
  openForm({ ...f, settings: { ...rest, kind: on, channel: '', name: '' } });
}

const everyText = (minutes: number) => (minutes === 1 ? 'every minute' : minutes === 60 ? 'every hour' : `every ${minutes} minutes`);

export function ago(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}
