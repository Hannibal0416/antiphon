import { DAY, EVERY, LIMITS, type AutoStart, type ChannelSettings, type ConnectorSettings, type GitHubSettings, type InboxView, type ListedConnector } from '../../inbox/api';
import { channelName, MESSENGERS, type Channel, type MessengerId } from '../../messengers/api';
import { button, make } from '../elements';
import { choicesOf, IDS, inviteButton, WORDS, withChosen, type Connected } from './messengers';
import { attempt, goTo, showProblem, type Page } from './page';
import { call } from './rpc';
import { head, keepFocus, keyed, NEW, Split } from './split';
import { field, select, textInput, toggle } from './workflows/parts';

const WHAT: Record<GitHubSettings['what'], string> = { issues: 'Issues', pulls: 'Pull requests', both: 'Issues and pull requests' };
const REFRESH_MS = 60_000;
/** Longer than each step in the extension may take together. */
const CONNECT_MS = 65_000;

/** Stops or resumes all of them. */
const tools = make('div', 'watching');
const split = new Split({ what: 'connectors', tools, show: (id) => (id === NEW ? newConnector(data!) : connector(data!.connectors.find((c) => c.id === id)!)) });
let data: InboxView | undefined;
/** The connector that is being made or changed. */
let form: { id?: string; settings: ConnectorSettings; backlog: boolean } | undefined;
/** Undefined while they are not known. */
let channels: Channel[] | undefined;
/** Workflows can only start by themselves in a copy of the project. */
let canCopy = false;
/** A messenger that is being connected: how to get a token is shown. */
let connecting: { on: MessengerId; token: string; busy?: boolean; problem?: string } | undefined;
const checking = new Set<string>();
/** What is wanted once it can be done: a connector to change, or a new one for a channel, which needs a messenger first. */
let wanted: { id: string } | { assistant?: string; on?: MessengerId; shown?: boolean } | undefined;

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
  const { assistant, on = IDS.find((x) => connected()[x]) } = wanted;
  if (!on || !connected()[on]) {
    // The form comes once it is connected. Only opened once, so that the user can look at something else meanwhile.
    if (wanted.shown) return;
    wanted.shown = true;
    form = undefined;
    if (on) connecting = { on, token: '' };
    split.open(NEW);
    return draw();
  }
  wanted = undefined;
  // People ask it by its name.
  openForm({ settings: { ...channelOf(on), ...(assistant && { word: assistant, assistant }) }, backlog: false });
}

const connected = (): Connected => data?.connected ?? {};
const channelOf = (kind: MessengerId): ChannelSettings => ({ kind, channel: '', name: '', word: '', every: 5 });

/** Every place that work can come from, and the ones that are set up. */
export const connectorsPage: Page = {
  id: 'connectors',
  title: 'Connectors',
  about: 'A connector brings in work from another place, and the Inbox sorts it. It only reads, and starts work by itself only if you allow that.',
  add: {
    label: 'New connector',
    run() {
      form = wanted = undefined;
      split.open(NEW);
    },
  },
  open(root) {
    split.mount(root);
    void load();
    // "3 min ago" gets old.
    window.setInterval(() => !root.hidden && data && draw(), REFRESH_MS);
  },
  select: (id) => split.open(id),
  changed(topic) {
    if (topic === 'inbox' || topic === 'assistants') void load();
  },
};

async function load(): Promise<void> {
  try {
    const [view, places] = await Promise.all([call('inbox.list'), call('runs.places')]);
    data = view;
    canCopy = places.copy;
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
  keepFocus(tools, () => tools.replaceChildren(...(any ? [
    make('span', paused ? 'warn' : 'dim', paused ? 'All are paused' : 'Read while VS Code is open'),
    keyed(button(paused ? 'Resume' : 'Pause All', paused ? '' : 'secondary', () => void act(paused ? 'Could not resume' : 'Could not pause', () => call('inbox.setPaused', { paused: !paused }))), 'paused'),
  ] : [])));
  split.draw([{ key: 'all', entries: data.connectors.map((c) => ({ key: c.id, name: nameOf(c), about: c.active && paused ? 'Paused' : c.active ? aboutOf(c).filter(Boolean).join(' · ') : 'Inactive', off: !c.active || paused, ...(c.active && c.problem && { badge: make('span', 'warn', 'Problem') }) })) }]);
}

function newConnector(view: InboxView): HTMLElement[] {
  if (form && !form.id) return [head('New connector', '', []), formOf(form)];
  const kinds = make('div', 'kinds');
  const channel = wanted && !('id' in wanted) && wanted;
  kinds.append(...(channel ? [] : [github(view)]), ...IDS.map((id) => messenger(id, connected()[id])));
  return [head('New connector', !channel ? 'Choose where the work comes from.' : channel.assistant ? `Connect one of these first. Then choose the channel in which people can ask ${channel.assistant}.` : 'Connect it first. Then choose the channel.', []), kinds];
}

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

const add = (settings: ConnectorSettings) => keyed(button('Add', '', () => openForm({ settings, backlog: false })), `add.${settings.kind}`);

const github = (view: InboxView) =>
  kind('GitHub', 'New issues and pull requests of a repository.', 'Uses the sign-in of the gh program.', bar(add({ kind: 'github', repo: view.repo, what: 'issues', label: '', every: 5 })));

const PLACES: Record<MessengerId, { about: string; token: string; app: string; steps: string[]; leaves: string; then?: string }> = {
  slack: {
    about: 'New messages in a channel, for your workflows or an assistant. Workflows can also ask you there.',
    token: 'xoxb-…',
    app: 'Create Slack app',
    steps: [
      'Create the Slack app. Its rights are filled in: it can read the channels it is invited to, with their files for voice messages, and post the answers that you send and, if you want that, the questions of your workflows. Your company may have to approve it.',
      'Slack then shows the credentials of the app. Copy the Bot token, which starts with xoxb-. If you closed that, open Install App on the page of the app. You need nothing else there.',
      'Paste it below and press Connect. It is kept in the secret storage of VS Code.',
      'In Slack, invite the app to a channel: /invite @Antiphon Inbox',
    ],
    leaves: 'To remove the app itself, delete it in Slack.',
  },
  discord: {
    about: 'New messages in a channel, for your workflows or an assistant. Workflows can also ask you there.',
    token: 'The token of the bot',
    app: 'Open Discord’s developer page',
    steps: [
      'On Discord’s developer page, press New Application and give it a name, such as Antiphon.',
      'Open Bot there. Switch on Message Content Intent, or messages arrive without their text, and save.',
      'On the same page, press Reset Token and copy the token. Paste it below and press Connect. It is kept in the secret storage of VS Code.',
      'Then press Add to a server here. The bot may see channels, write and send voice messages in them, and read what is written there.',
    ],
    leaves: 'To remove the bot itself, delete its application on Discord’s developer page.',
    then: 'Once the bot is in your server, press Add to bring in the messages of a channel. To be asked there by workflows, open Where to ask me on the Workflows page.',
  },
  telegram: {
    about: 'New messages in a group or in the chat with a bot, for your workflows or an assistant. Workflows can also ask you there.',
    token: '123456:ABC…',
    app: 'Open BotFather',
    steps: [
      'Open BotFather in Telegram and send it /newbot. It asks for a name, and for a user name that ends in “bot”.',
      'Copy the token that it sends you. Paste it below and press Connect. It is kept in the secret storage of VS Code.',
      'Then press Open the bot here, and Start in Telegram. For a group, add the bot to it instead.',
    ],
    leaves: 'To remove the bot itself, send /deletebot to BotFather.',
    then: 'Press Start in the chat with the bot, or add it to a group. Within 24 hours, press Add to bring in the messages of that chat. To be asked there by workflows, open Where to ask me on the Workflows page.',
  },
};

function messenger(on: MessengerId, team: string | undefined): HTMLElement {
  const { about, token, app, steps, then } = PLACES[on];
  const name = MESSENGERS[on];
  if (team) {
    const buttons = [add(channelOf(on)), ...inviteButton(on, 'secondary', `${on}.invite`), keyed(button('Disconnect…', 'secondary', () => void disconnect(on)), `${on}.disconnect`)];
    return kind(name, about, `Connected to ${team}.`, ...(then ? [make('p', 'hint', then)] : []), bar(...buttons));
  }
  if (connecting?.on !== on) return kind(name, about, 'Not connected.', bar(keyed(button('Connect…', '', () => redraw(() => (connecting = { on, token: '' }))), `${on}.steps`)));
  const c = connecting;
  const list = make('ol', '');
  list.append(...steps.map((text) => make('li', '', text)));
  const create = keyed(button(app, 'secondary', () => void attempt(`Could not open ${name}`, () => call('messengers.newApp', { on }))), `${on}.newApp`);
  const box = textInput(`${on}.token`, c.token, token, (v) => (c.token = v));
  box.type = 'password';
  box.addEventListener('keydown', (e) => e.key === 'Enter' && void connect(c));
  const go = keyed(button(c.busy ? 'Connecting…' : 'Connect', '', () => void connect(c)), `${on}.connect`);
  go.disabled = !!c.busy;
  const cancel = keyed(button('Cancel', 'secondary', () => redraw(() => (connecting = wanted = undefined))), `${on}.cancel`);
  return kind(name, about, 'Not connected.', list, field('Bot token', box), ...(c.problem ? [make('p', 'note error', c.problem)] : []), bar(go, create, cancel));
}

async function connect(c: NonNullable<typeof connecting>): Promise<void> {
  if (c.busy) return;
  if (!c.token.trim()) return redraw(() => (c.problem = 'Paste the token first.'));
  redraw(() => ((c.busy = true), (c.problem = '')));
  try {
    let timer = 0;
    const late = new Promise<never>((_, no) => (timer = window.setTimeout(() => no(new Error('the extension did not answer. Press Cmd+R and try again')), CONNECT_MS)));
    await Promise.race([call('messengers.connect', { on: c.on, token: c.token }), late]).finally(() => clearTimeout(timer));
    if (connecting === c) connecting = undefined;
  } catch (err) {
    c.problem = `Could not connect ${MESSENGERS[c.on]}: ${(err as Error).message}`;
  }
  redraw(() => (c.busy = false));
  await load();
}

async function disconnect(on: MessengerId): Promise<void> {
  const name = MESSENGERS[on];
  await act(`Could not disconnect ${name}`, async () => {
    const detail = `The token is deleted here, for all projects. Connectors for ${name} stay, but bring in nothing, and workflows no longer ask there. ${PLACES[on].leaves}`;
    if (await call('hub.confirm', { message: `Disconnect ${name}?`, detail, action: 'Disconnect' })) await call('messengers.disconnect', { on });
  });
}

// ---- the ones that are set up

export const nameOf = (c: ConnectorSettings): string => (c.kind === 'github' ? `GitHub: ${c.repo}` : `${MESSENGERS[c.kind]}: ${channelName(c.kind, c.name)}`);
const aboutOf = (c: ConnectorSettings) => (c.kind === 'github' ? [WHAT[c.what], c.label && `label “${c.label}”`] : [c.word ? `messages with “${c.word}”` : 'All messages', c.assistant && `${c.assistant} answers${c.anyone ? ' anyone' : ''}`]);

function connector(c: ListedConnector): HTMLElement[] {
  if (form?.id === c.id) return [head(nameOf(c), '', []), formOf(form)];
  const active = make('label', 'switch');
  const box = keyed(make('input', ''), `active.${c.id}`);
  box.type = 'checkbox';
  box.setAttribute('role', 'switch');
  box.checked = c.active;
  box.addEventListener('change', () => void act('Could not switch it', () => call('inbox.setActive', { id: c.id, active: box.checked })));
  active.append(box, c.active ? 'Active' : 'Inactive');
  const check = keyed(button('Check now', 'secondary', () => void checkNow(c.id)), `check.${c.id}`);
  check.disabled = checking.has(c.id);
  const change = keyed(button('Edit', '', () => openForm({ id: c.id, settings: settingsOf(c), backlog: false })), `edit.${c.id}`);
  const rare = [keyed(button('Delete…', 'secondary', () => void removeConnector(c)), `delete.${c.id}`)];
  const when = !c.active || data?.paused ? 'Not checked, and nothing is sorted' : checking.has(c.id) ? 'Checking…' : c.checked ? `Checked ${ago(c.checked)}` : 'Not checked yet';
  const parts = [head(nameOf(c), [...aboutOf(c), everyText(c.every), when].filter(Boolean).join(' · '), [change, ...(c.active && !data?.paused ? [check] : [])], rare), active];
  if (c.problem) parts.push(make('p', 'note error', c.problem));
  if (c.auto) parts.push(make('p', '', autoText(c.auto, c.starts)));
  parts.push(bar(keyed(button('Open Inbox', 'secondary', () => goTo('inbox')), 'inbox')));
  return parts;
}

function autoText({ workflows, from, limit }: AutoStart, starts: number[] = []): string {
  const recent = starts.filter((at) => Date.now() - at < DAY).length;
  return `Starts ${workflows.map((w) => `/${w}`).join(', ')} by itself, for ${from === 'team' ? 'your team' : 'anyone'} · ${recent} of ${limit} in 24 hours`;
}

const settingsOf = (c: ListedConnector): ConnectorSettings => ({ ...ownSettings(c), ...(c.auto && { auto: structuredClone(c.auto) }) });
const ownSettings = (c: ListedConnector): ConnectorSettings =>
  c.kind === 'github' ? { kind: c.kind, repo: c.repo, what: c.what, label: c.label, every: c.every } : { kind: c.kind, channel: c.channel, name: c.name, word: c.word, every: c.every, ...(c.assistant && { assistant: c.assistant, ...(c.anyone && { anyone: true }) }) };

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
  split.open(f.id ?? NEW);
  document.querySelector<HTMLElement>('.page-connectors [data-key^="form."]')?.focus();
  if (f.settings.kind !== 'github') void loadChannels(f.settings.kind);
}

async function loadChannels(on: MessengerId): Promise<void> {
  redraw(() => (channels = undefined));
  const found = connected()[on] && (await attempt('Could not read the channels', () => call('messengers.channels', { on })));
  // Another one may have been chosen meanwhile.
  if (form?.settings.kind === on) redraw(() => (channels = found || []));
}

const PRIVACY = {
  github: 'Uses the GitHub sign-in of the gh program and only reads. Your agent for background work, or the one you talk to, sorts each item, which uses a little of its limits. Claude uses a small model for it.',
  channel: 'Each message is sent to your agent for background work, or the one you talk to, which sorts it and uses a little of its limits. Claude uses a small model for it. Choose channels whose messages may go there.',
};

const ANSWERS = 'Each message is given to the assistant, which looks into the project for an answer and uses the limits of its agent, at most 30 times in 24 hours. The answer waits in the Inbox until you send it.';

/** Kept in `form`, so drawing again loses nothing. */
function formOf(f: NonNullable<typeof form>): HTMLElement {
  const { settings: s } = f;
  const el = make('div', 'connectorForm');
  const row = make('div', 'row');
  row.append(...(s.kind === 'github' ? githubFields(s) : channelFields(s, f)), field('Check', select('form.every', EVERY.map((n) => [String(n), everyText(n)]), String(s.every), (v) => (s.every = Number(v)))));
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
  if (!f.id) el.append(make('strong', '', s.kind === 'github' ? 'GitHub' : MESSENGERS[s.kind]));
  el.append(row);
  if (!f.id) {
    const [label, hint] = s.kind === 'github' ? ['Also bring in what is open now', 'The 20 newest.'] : ['Also bring in the latest messages', 'Up to 20.'];
    el.append(toggle('form.backlog', label, `${hint} Otherwise only what is new from now on.`, f.backlog, (on) => (f.backlog = on)));
  }
  // Questions start nothing.
  const answers = s.kind !== 'github' && s.assistant;
  if (!answers) el.append(...autoFields(s));
  el.append(
    make('p', 'hint', answers ? ANSWERS : PRIVACY[s.kind === 'github' ? 'github' : 'channel']),
    bar(keyed(button(f.id ? 'Save' : 'Add', '', () => void save()), 'form.save'), keyed(button('Cancel', 'secondary', () => redraw(() => (form = undefined))), 'form.cancel')),
  );
  return el;
}

/** What the connector may start without asking. */
function autoFields(s: ConnectorSettings): HTMLElement[] {
  const names = data?.workflows ?? [];
  const hint = !canCopy
    ? 'Needs a git repository with at least one commit, because this work is done in a copy of the project.'
    : names.length
      ? 'Works in a copy of the project. It may edit there without asking; commands and everything else still wait for your yes under Runs.'
      : 'Make a workflow first, on the Workflows page.';
  const start = toggle('form.auto', 'Start workflows by itself', hint, !!s.auto, (on) => redraw(() => (s.auto = on ? { workflows: [], from: 'team', limit: 3 } : undefined)));
  if (!s.auto && (!canCopy || !names.length)) start.querySelector('input')!.disabled = true;
  if (!s.auto) return [start];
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
    field('For items from', select('form.from', [['team', 'My team'], ['anyone', s.kind === 'github' ? 'Anyone' : 'Anyone, also guests and apps']], auto.from, (v) => redraw(() => (auto.from = v as AutoStart['from']))), `Your team: ${s.kind === 'github' ? 'people with access to the repository' : WORDS[s.kind].team}.`),
    field('At most in 24 hours', select('form.limit', LIMITS.map((n) => [String(n), String(n)]), String(auto.limit), (v) => (auto.limit = Number(v)))),
  );
  const parts = [start, which, row];
  if (auto.from === 'anyone') parts.push(make('p', 'note', 'Anyone who can write there can then give your agents work and use up your limits. Their text may try to mislead an agent.'));
  return parts;
}

const githubFields = (s: GitHubSettings) => [
  field('Repository', textInput('form.repo', s.repo, 'owner/name', (v) => (s.repo = v))),
  field('Bring in', select('form.what', Object.entries(WHAT) as [string, string][], s.what, (v) => (s.what = v as GitHubSettings['what']))),
  field('Only with the label', textInput('form.label', s.label, 'Any', (v) => (s.label = v))),
];

function channelFields(s: ChannelSettings, f: NonNullable<typeof form>): HTMLElement[] {
  const on = s.kind;
  const words = WORDS[on];
  // One that is there stays with its messenger: another one reads something else.
  const first = f.id ? [] : [field('From', select('form.on', choicesOf(connected()), on, (v) => void choose(v as MessengerId, s, f)))];
  const all = withChosen(channels, s.channel, s.name);
  const none = !channels ? 'Loading…' : !connected()[on] ? `${MESSENGERS[on]} is not connected` : channels.length ? `Choose a ${words.channel}` : words.none;
  const choice = select('form.channel', [['', none], ...all.map((c): [string, string] => [c.id, channelName(on, c.name)])], s.channel, (id) => {
    s.channel = id;
    s.name = all.find((c) => c.id === id)?.name ?? '';
  });
  const channel = field(words.channel === 'chat' ? 'Chat' : 'Channel', choice, [words.which, words.reads].filter(Boolean).join(' '));
  channel.append(keyed(button('Look again', 'link', () => void loadChannels(on)), 'form.again'), ...inviteButton(on, 'link', 'form.invite'));
  const names = data?.assistants ?? [];
  // Also one that was deleted, to choose another.
  const who = select(
    'form.assistant',
    [['', 'Work for a workflow'], ...[...new Set([...names, ...(s.assistant ? [s.assistant] : [])])].map((n): [string, string] => [n, `Questions for ${n}${names.includes(n) ? '' : ' (not found)'}`])],
    s.assistant ?? '',
    (v) =>
      redraw(() => {
        // People then ask it by its name, unless another text was chosen.
        if (!s.word || s.word === s.assistant) s.word = v;
        s.assistant = v || undefined;
        if (v) delete f.settings.auto;
        else delete s.anyone;
      }),
  );
  const about = names.length ? undefined : 'To have questions answered, make an assistant first, on the Assistants page.';
  const whom = s.assistant ? [field('It answers', select('form.anyone', [['', 'My team'], ['yes', 'Anyone who can write there']], s.anyone ? 'yes' : '', (v) => (v ? (s.anyone = true) : delete s.anyone)), `Your team: ${words.team}. You decide about the others in the Inbox.`)] : [];
  return [...first, channel, field('Messages are', who, about), ...whom, field('Only with the text', textInput('form.word', s.word, 'Any, or such as bug:', (v) => (s.word = v)))];
}

/** The rest of what was filled in stays. */
function choose(on: MessengerId, s: ChannelSettings, f: NonNullable<typeof form>): void {
  if (!connected()[on]) {
    wanted = { on, assistant: s.assistant };
    return openWanted();
  }
  openForm({ ...f, settings: { ...f.settings, ...s, kind: on, channel: '', name: '' } });
}

const everyText = (minutes: number) => (minutes === 1 ? 'every minute' : minutes === 60 ? 'every hour' : `every ${minutes} minutes`);

export function ago(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}
