import { channelName, MESSENGERS, type Channel, type MessengerId, type Person } from '../../../messengers/api';
import type { AskChoice, AskPlace } from '../../../workflows/api';
import { button, make } from '../../elements';
import { attempt, goTo } from '../page';
import { call } from '../rpc';
import { field, select, toggle } from './parts';

/** What each messenger is connected to. */
export type Connected = Partial<Record<MessengerId, string>>;

interface AskHost<T> {
  ask: T;
  connected: Connected;
  /** Who answers for another workflow is most likely the same person. */
  usual: AskPlace | undefined;
  change(ask: T): void;
  draw(): void;
}

/** Missing while they are not known. A messenger is only asked once somebody wants this. */
const channels = new Map<MessengerId, Channel[]>();
const members = new Map<string, Person[]>();
const loading = new Set<string>();

/** Something is missing, so it can't be saved. */
export function askError(ask: AskChoice): string | undefined {
  if (!ask || ask === 'off') return undefined;
  if (!ask.channel) return `Choose the ${MESSENGERS[ask.on]} ${ask.on === 'telegram' ? 'chat' : 'channel'} to be asked in, or switch that off.`;
  return ask.person ? undefined : `Choose who answers on ${MESSENGERS[ask.on]}.`;
}

/** Nothing if the workflows of this project only ask in VS Code. */
export function askText(ask: AskChoice, project: AskPlace | undefined): string | undefined {
  if (ask === 'off') return project && 'Asks only in VS Code, unlike other workflows of this project.';
  const place = ask ?? project;
  return place && `Asks ${place.personName} in ${channelName(place.on, place.name)} on ${MESSENGERS[place.on]} when it waits for more than a minute.${ask ? '' : ' All workflows of this project do, unless they say otherwise.'}`;
}

const ABOUT = 'If you don’t answer a question or an approval here within a minute, you are asked in a channel, and the work goes on with your reply. Works while VS Code is open.';

/** One was connected or disconnected. */
export function forgetMessengers(): void {
  channels.clear();
  members.clear();
}

async function load<T>(key: string, draw: () => void, what: string, read: () => Promise<T>, keep: (found: T | undefined) => void): Promise<void> {
  if (loading.has(key)) return;
  loading.add(key);
  const found = await attempt(what, read);
  loading.delete(key);
  keep(found);
  draw();
}

const IDS = Object.keys(MESSENGERS) as MessengerId[];

/** The one that is used already, or else one that works. */
function begun({ usual, connected }: Pick<AskHost<never>, 'usual' | 'connected'>): AskPlace {
  if (usual && connected[usual.on]) return { ...usual, channel: '', name: '' };
  return { on: IDS.find((id) => connected[id]) ?? 'slack', channel: '', name: '', person: '', personName: '' };
}

/** Of one workflow. `project` is where it asks if nothing else is chosen. */
export function askFields(h: AskHost<AskChoice> & { project: AskPlace | undefined }): HTMLElement {
  const { ask, project } = h;
  const el = make('div', 'askOutside');
  const choices: [string, string][] = [['', project ? `As in the whole project: ${project.personName} in ${channelName(project.on, project.name)} on ${MESSENGERS[project.on]}` : 'Only in VS Code'], ['own', project ? 'In another channel' : 'Also in a channel']];
  // Without a place for the project, there is nothing to stay out of.
  if (project || ask === 'off') choices.push(['off', project ? 'Only in VS Code' : 'Only in VS Code, also once the project has a channel']);
  const pick = select('ask', choices, ask === 'off' ? ask : ask ? 'own' : '', (to) => h.change(to === 'own' ? begun(h) : to === 'off' ? to : undefined));
  el.append(field('Where to ask me', pick, ABOUT));
  if (ask && ask !== 'off') el.append(...placeFields({ ...h, ask }));
  return el;
}

/** For all workflows of the project. */
export function askProjectFields(h: AskHost<AskPlace | undefined>): HTMLElement {
  const { ask } = h;
  const el = make('div', 'askOutside');
  el.append(toggle('ask.project', 'Ask me in a channel for all workflows of this project', `${ABOUT} A workflow can choose another channel, or only VS Code, under Edit.`, !!ask, (yes) => h.change(yes ? begun(h) : undefined)));
  if (ask) el.append(...placeFields({ ...h, ask }));
  return el;
}

const READERS = 'Everybody in the channel can read the questions, with the plan or result they are about, so a private channel is best.';
const WORDS: Record<MessengerId, { channel: string; none: string; which: string; who: string; readers: string }> = {
  slack: { channel: 'channel', none: 'The app is in no channel yet', which: 'Only channels that the Slack app was invited to.', who: '', readers: READERS },
  discord: { channel: 'channel', none: 'The bot is in no server yet', which: 'Only channels that the bot can see.', who: ' If you are not in the list, write something in the channel and press Look again.', readers: READERS },
  telegram: {
    channel: 'chat', none: 'Nobody wrote to the bot lately', which: 'Only chats with the bot in which something happened in the last 24 hours. Press Start there, or add it to a group.',
    who: ' In a group, write /start there if you are not in the list.', readers: 'Reply to the message itself, as other workflows can ask in the same chat. In a group everybody can read the questions, with the plan or result they are about, so the chat with only the bot is best.',
  },
};

function placeFields(h: { ask: AskPlace; connected: Connected; change(ask: AskPlace): void; draw(): void }): HTMLElement[] {
  const { ask } = h;
  const { on } = ask;
  const name = MESSENGERS[on];
  const row = make('div', 'row');
  // Who answers there is someone else's id here.
  row.append(field('With', select('ask.on', IDS.map((id) => [id, h.connected[id] ? `${MESSENGERS[id]}: ${h.connected[id]}` : `${MESSENGERS[id]} (not connected)`]), on, (id) =>
    h.change({ on: id as MessengerId, channel: '', name: '', person: '', personName: '' }))));
  if (!h.connected[on]) {
    const connect = button(`Connect ${name}`, 'link', () => goTo('connectors'));
    connect.dataset.key = 'ask.connect';
    const note = make('p', 'hint', `${name} is not connected. `);
    note.append(connect);
    return [row, note];
  }
  const mine = channels.get(on);
  if (!mine) void load(on, h.draw, 'Could not read the channels', () => call('messengers.channels', { on }), (found) => channels.set(on, found ?? []));
  const place = `${on} ${ask.channel}`;
  const people = members.get(place);
  if (ask.channel && !people) {
    const { channel } = ask;
    void load(place, h.draw, 'Could not read who is in the channel', () => call('messengers.members', { on, channel }), (found) => members.set(place, found ?? []));
  }
  const names = withChosen(mine, ask.channel, ask.name);
  const words = WORDS[on];
  const where = select('ask.channel', [['', !mine ? 'Loading…' : mine.length ? `Choose a ${words.channel}` : words.none], ...names.map((c): [string, string] => [c.id, channelName(on, c.name)])], ask.channel, (id) =>
    h.change({ ...ask, channel: id, name: names.find((c) => c.id === id)?.name ?? '' }));
  const again = button('Look again', 'link', () => {
    forgetMessengers();
    h.draw();
  });
  again.dataset.key = 'ask.again';
  const channel = field(on === 'telegram' ? 'Chat' : 'Channel', where, words.which);
  channel.append(again);
  const all = withChosen(people, ask.person, ask.personName);
  const who = select('ask.person', [['', !ask.channel ? `Choose a ${words.channel} first` : !people ? 'Loading…' : 'Choose yourself'], ...all.map((p): [string, string] => [p.id, p.name])], ask.person, (id) =>
    h.change({ ...ask, person: id, personName: all.find((p) => p.id === id)?.name ?? '' }));
  row.append(channel, field('Who answers', who, `Only the replies of this person count.${words.who}`));
  return [row, make('p', 'hint', `${words.readers} Whether a command may run or a file may change is only decided in VS Code. This is kept for you and this project, and doesn’t go along when you share a workflow.`)];
}

/** The one that was chosen stays, also if it is no longer listed. */
function withChosen(list: Channel[] | undefined, id: string, name: string): Channel[] {
  const known = list ?? [];
  return id && !known.some((x) => x.id === id) ? [{ id, name }, ...known] : known;
}
