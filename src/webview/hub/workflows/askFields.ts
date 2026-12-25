import type { SlackChannel, SlackMember } from '../../../inbox/api';
import type { AskChoice, AskPlace } from '../../../workflows/api';
import { button, make } from '../../elements';
import { attempt, goTo } from '../page';
import { call } from '../rpc';
import { field, select, toggle } from './parts';

interface AskHost<T> {
  ask: T;
  /** The Slack workspace that is connected. */
  slack: string | undefined;
  /** Who answers for another workflow is most likely the same person. */
  usual: AskPlace | undefined;
  change(ask: T): void;
  draw(): void;
}

/** Undefined while they are not known. Slack is only asked once somebody wants this. */
let channels: SlackChannel[] | undefined;
const members = new Map<string, SlackMember[]>();
const loading = new Set<string>();

/** Something is missing, so it can't be saved. */
export function askError(ask: AskChoice): string | undefined {
  if (!ask || ask === 'off') return undefined;
  if (!ask.channel) return 'Choose the Slack channel to be asked in, or switch that off.';
  return ask.person ? undefined : 'Choose who answers in Slack.';
}

/** Nothing if Slack plays no part in this project. */
export function askText(ask: AskChoice, project: AskPlace | undefined): string | undefined {
  if (ask === 'off') return project && 'Never asks in Slack, unlike other workflows of this project.';
  const place = ask ?? project;
  return place && `Asks ${place.personName} in #${place.name} on Slack when it waits for more than a minute.${ask ? '' : ' All workflows of this project do, unless they say otherwise.'}`;
}

const ABOUT = 'If you don’t answer a question or an approval here within a minute, you are asked in a channel, and the work goes on with your reply. Works while VS Code is open.';

/** Slack was connected or disconnected. */
export function forgetSlack(): void {
  channels = undefined;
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

const begun = (usual: AskPlace | undefined): AskPlace => ({ channel: '', name: '', person: usual?.person ?? '', personName: usual?.personName ?? '' });

/** Of one workflow. `project` is where it asks if nothing else is chosen. */
export function askFields(h: AskHost<AskChoice> & { project: AskPlace | undefined }): HTMLElement {
  const { ask, project } = h;
  const el = make('div', 'askInSlack');
  const choices: [string, string][] = [['', project ? `Yes, as in the whole project: ${project.personName} in #${project.name}` : 'No'], ['own', project ? 'Yes, in another channel' : 'Yes, in a channel']];
  // Without a place for the project, there is nothing to stay out of.
  if (project || ask === 'off') choices.push(['off', project ? 'No' : 'No, also not once the project has a channel']);
  const pick = select('ask', choices, ask === 'off' ? ask : ask ? 'own' : '', (to) => h.change(to === 'own' ? begun(h.usual) : to === 'off' ? to : undefined));
  pick.disabled = !h.slack && !ask && !project;
  el.append(field('Ask me in Slack', pick, ABOUT));
  if (!h.slack) el.append(notConnected());
  else if (ask && ask !== 'off') el.append(...placeFields({ ...h, ask }));
  return el;
}

/** For all workflows of the project. */
export function askProjectFields(h: AskHost<AskPlace | undefined>): HTMLElement {
  const { ask, slack } = h;
  const el = make('div', 'askInSlack');
  const on = toggle('ask.project', 'Ask me in Slack for all workflows of this project', `${ABOUT} A workflow can choose another channel, or no Slack, under Edit.`, !!ask, (yes) => h.change(yes ? begun(h.usual) : undefined));
  on.querySelector('input')!.disabled = !slack && !ask;
  el.append(on);
  if (!slack) el.append(notConnected());
  else if (ask) el.append(...placeFields({ ...h, ask }));
  return el;
}

function notConnected(): HTMLElement {
  const connect = button('Connect Slack', 'link', () => goTo('connectors'));
  connect.dataset.key = 'ask.connect';
  const note = make('p', 'hint', 'Slack is not connected. ');
  note.append(connect);
  return note;
}

function placeFields(h: { ask: AskPlace; change(ask: AskPlace): void; draw(): void }): HTMLElement[] {
  const { ask } = h;
  const readChannels = () => load('', h.draw, 'Could not read the channels', () => call('slack.channels'), (found) => (channels = found ?? []));
  if (!channels) void readChannels();
  const people = members.get(ask.channel);
  if (ask.channel && !people) {
    const { channel } = ask;
    void load(channel, h.draw, 'Could not read who is in the channel', () => call('slack.members', { channel }), (found) => members.set(channel, found ?? []));
  }
  const row = make('div', 'row');
  const names = withChosen(channels, ask.channel, ask.name);
  const where = select('ask.channel', [['', !channels ? 'Loading…' : channels.length ? 'Choose a channel' : 'The app is in no channel yet'], ...names.map((c): [string, string] => [c.id, `#${c.name}`])], ask.channel, (id) =>
    h.change({ ...ask, channel: id, name: names.find((c) => c.id === id)?.name ?? '' }));
  const again = button('Look again', 'link', () => {
    forgetSlack();
    h.draw();
  });
  again.dataset.key = 'ask.again';
  const channel = field('Channel', where, 'Only channels that the Slack app was invited to.');
  channel.append(again);
  const all = withChosen(people, ask.person, ask.personName);
  const who = select('ask.person', [['', !ask.channel ? 'Choose a channel first' : !people ? 'Loading…' : 'Choose yourself'], ...all.map((p): [string, string] => [p.id, p.name])], ask.person, (id) =>
    h.change({ ...ask, person: id, personName: all.find((p) => p.id === id)?.name ?? '' }));
  row.append(channel, field('Who answers', who, 'Only the replies of this person count.'));
  return [row, make('p', 'hint', 'Everybody in the channel can read the questions, with the plan or result they are about, so a private channel is best. Whether a command may run or a file may change is only decided in VS Code. This is kept for you and this project, and doesn’t go along when you share a workflow.')];
}

/** The one that was chosen stays, also if Slack no longer lists it. */
function withChosen(list: SlackChannel[] | undefined, id: string, name: string): SlackChannel[] {
  const known = list ?? [];
  return id && !known.some((x) => x.id === id) ? [{ id, name }, ...known] : known;
}
