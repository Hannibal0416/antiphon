import type { SlackChannel, SlackMember } from '../../../inbox/api';
import type { AskPlace } from '../../../workflows/api';
import { button, make } from '../../elements';
import { attempt, goTo } from '../page';
import { call } from '../rpc';
import { field, select, toggle } from './parts';

export interface AskHost {
  ask: AskPlace | undefined;
  /** The Slack workspace that is connected. */
  slack: string | undefined;
  /** Who answers for another workflow is most likely the same person. */
  usual: AskPlace | undefined;
  change(ask: AskPlace | undefined): void;
  draw(): void;
}

/** Undefined while they are not known. Slack is only asked once somebody wants this. */
let channels: SlackChannel[] | undefined;
const members = new Map<string, SlackMember[]>();
const loading = new Set<string>();

/** Something is missing, so it can't be saved. */
export const askError = (ask: AskPlace | undefined): string | undefined =>
  ask && (!ask.channel ? 'Choose the Slack channel to be asked in, or switch that off.' : !ask.person ? 'Choose who answers in Slack.' : undefined);

export const askText = (ask: AskPlace): string => `Asks ${ask.personName} in #${ask.name} on Slack when it waits for more than a minute.`;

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

export function askFields(h: AskHost): HTMLElement {
  const { ask, slack } = h;
  const el = make('div', 'askInSlack');
  const about = 'If you don’t answer a question or an approval here within a minute, you are asked in a channel, and the work goes on with your reply. Works while VS Code is open.';
  const on = toggle('ask', 'Ask me in Slack', about, !!ask, (yes) =>
    h.change(yes ? { channel: '', name: '', person: h.usual?.person ?? '', personName: h.usual?.personName ?? '' } : undefined));
  el.append(on);
  if (!slack) {
    on.querySelector('input')!.disabled = !ask;
    const connect = button('Connect Slack', 'link', () => goTo('connectors'));
    connect.dataset.key = 'ask.connect';
    const note = make('p', 'hint', 'Slack is not connected. ');
    note.append(connect);
    el.append(note);
    return el;
  }
  if (!ask) return el;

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
  el.append(row, make('p', 'hint', 'Everybody in the channel can read the questions, with the plan or result they are about, so a private channel is best. Whether a command may run or a file may change is only decided in VS Code. This is kept for you and this project, and doesn’t go along when you share the workflow.'));
  return el;
}

/** The one that was chosen stays, also if Slack no longer lists it. */
function withChosen(list: SlackChannel[] | undefined, id: string, name: string): SlackChannel[] {
  const known = list ?? [];
  return id && !known.some((x) => x.id === id) ? [{ id, name }, ...known] : known;
}
