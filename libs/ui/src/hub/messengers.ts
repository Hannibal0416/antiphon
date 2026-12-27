import { MESSENGERS, type Channel, type MessengerId } from '@antiphon/shared/messengers/api';
import { appName } from '../app';
import { button } from '../elements';
import { attempt } from './page';
import { call } from './rpc';
import { select } from './workflows/parts';

/** What each messenger is connected to. */
export type Connected = Partial<Record<MessengerId, string>>;
export const IDS = Object.keys(MESSENGERS) as MessengerId[];

interface Words {
  channel: 'channel' | 'chat';
  /** In place of a choice, if there is none. */
  none: string;
  which: string;
  /** The button that lets the app into a place, on a page of the messenger. */
  invite?: string;
  /** Who counts as the user's team there. */
  team: string;
  /** What has to be done to read more than replies. */
  reads?: string;
  /** What voice messages need, if that may be missing. */
  voice?: string;
}
export const WORDS: Record<MessengerId, Words> = {
  slack: {
    channel: 'channel',
    none: 'The app is in no channel yet',
    which: 'Only channels that the app was invited to: write /invite @Antiphon Inbox there, or the name that your app has.',
    team: 'full members of your workspace',
    voice: 'A Slack app that you made earlier first needs the rights files:read and files:write.',
  },
  discord: {
    channel: 'channel',
    none: 'The bot is in no server yet',
    which: 'Only channels that the bot can see.',
    invite: 'Add to a server',
    team: 'who manages the server, and everybody in a private channel',
  },
  telegram: {
    channel: 'chat',
    none: 'Nobody wrote to the bot lately',
    which: 'Only chats with the bot in which something happened in the last 24 hours. Press Start there, or add it to a group.',
    invite: 'Open the bot',
    team: 'the person of the chat, and everybody in a private group',
    reads: `In a group, make the bot an administrator, or it only gets replies to it. Telegram keeps messages for 24 hours, so open ${appName} once a day.`,
  },
};

/** To choose one of them, also one that has to be connected first. */
export const choicesOf = (connected: Connected): [string, string][] => IDS.map((id) => [id, connected[id] ? `${MESSENGERS[id]}: ${connected[id]}` : `${MESSENGERS[id]} (not connected)`]);

/** The one that was chosen stays, also if it is no longer listed. */
export function withChosen(list: Channel[] | undefined, id: string, name: string): Channel[] {
  const known = list ?? [];
  return id && !known.some((x) => x.id === id) ? [{ id, name }, ...known] : known;
}

/** Text always comes along, so that nothing has to be listened to. */
export const aloudSelect = (key: string, aloud: boolean, change: (aloud: boolean) => void): HTMLSelectElement =>
  select(
    key,
    [
      ['', 'Text'],
      ['voice', 'Voice and text'],
    ],
    aloud ? 'voice' : '',
    (to) => change(!!to),
  );

export function inviteButton(on: MessengerId, cls: string, key: string): HTMLElement[] {
  const { invite } = WORDS[on];
  if (!invite) return [];
  const b = button(invite, cls, () => void attempt(`Could not open ${MESSENGERS[on]}`, () => call('messengers.invite', { on })));
  b.dataset.key = key;
  return [b];
}
