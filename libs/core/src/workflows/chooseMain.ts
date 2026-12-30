import { MESSENGERS, type MessengerId } from '@antiphon/shared/messengers/api';
import { connectedIds, pickChat, type Connectable } from '../messengers/pickChat';
import type { RemotePlace } from '../remote/place';
import { appName, host, pickOne } from '../host';
import { errMessage } from '../util';
import { ASK_PROJECT, projectPlace } from './askPlaces';
import { keepAsked, shouldAskMain } from './mainChat';

interface Memory {
  recall<T>(key: string): T | undefined;
  remember(key: string, value: unknown): void;
}

const NOT_NOW = 'Not now';
const CHOOSE = 'Choose Chat…';
const onlyHere = () => `Only in ${appName()}`;

/**
 * Asks once, when a chat app is connected and the project has no channel yet.
 * Without the user's choice nothing is posted anywhere, as before.
 */
/** One question at a time: a run that starts while the user still chooses doesn't ask again. */
let open: Promise<boolean> | undefined;

/** True if a channel was chosen. */
export function offerMainChat(m: Memory, messengers: Connectable, remote: RemotePlace | undefined): Promise<boolean> {
  open ??= offer(m, messengers, remote).finally(() => (open = undefined));
  return open;
}

async function offer(m: Memory, messengers: Connectable, remote: RemotePlace | undefined): Promise<boolean> {
  const connected = await connectedIds(messengers);
  if (!shouldAskMain(m, connected)) return false;
  // Before the question, so that Not now, or closing it, counts as an answer.
  keepAsked(m, connected);
  const names = connected.map((id) => MESSENGERS[id]);
  const only = connected.length === 1;
  const pick = await host().tell(
    'info',
    {
      text: only
        ? `${names[0]} is connected. Should Antiphon use it to talk to you about this project?`
        : `${names.join(' and ')} are connected. Which one should Antiphon use to talk to you about this project?`,
      detail: `Questions of workflows, notices about completed and failed runs, and runs suspended when ${appName()} closes go there. A workflow can still choose another channel under Edit.`,
    },
    ...(only ? [CHOOSE] : names),
    NOT_NOW,
  );
  const id = only && pick === CHOOSE ? connected[0] : connected.find((c) => MESSENGERS[c] === pick);
  return id ? chooseFor(m, messengers, remote, id) : false;
}

/** The command: also to change the main chat app, or to keep the project only in the app. True if it changed. */
export async function chooseMainChat(m: Memory, messengers: Connectable, remote: RemotePlace | undefined): Promise<boolean> {
  const connected = await connectedIds(messengers);
  if (!connected.length) {
    void host().tell('info', 'Connect Telegram, Slack or Discord on the Connectors page first.');
    return false;
  }
  keepAsked(m, connected);
  const now = projectPlace(m);
  const on = await pickOne(
    [
      ...connected.map((id) => ({ label: MESSENGERS[id], id: id as string, description: now?.on === id ? `Now: ${now.name}` : undefined })),
      ...(now ? [{ label: onlyHere(), id: 'off', description: `Nothing about this project is posted outside ${appName()}` }] : []),
    ],
    { title: 'The main chat app of this project', placeHolder: 'Where Antiphon asks you and tells you about runs' },
  );
  if (!on) return false;
  if (on.id === 'off') {
    m.remember(ASK_PROJECT, undefined);
    void host().tell('info', `This project now asks only in ${appName()}. Workflows with a channel of their own still use it.`);
    return true;
  }
  return chooseFor(m, messengers, remote, on.id as MessengerId);
}

async function chooseFor(m: Memory, messengers: Connectable, remote: RemotePlace | undefined, id: MessengerId): Promise<boolean> {
  try {
    const place = await pickChat(await messengers[id].api(), id, { chat: `Which ${MESSENGERS[id]} chat for this project?`, person: 'Who answers there? That is you: only that person can answer.' });
    if (!place) return false;
    m.remember(ASK_PROJECT, place);
    // The remote chat is one for all windows of the Mac, so it is only offered, never replaced.
    if (remote && !remote.read()) {
      const yes = 'Use it';
      const also = await host().tell(
        'info',
        {
          text: `${MESSENGERS[id]}, ${place.name} is the main chat app of this project now. Also talk to your open chats from there, from your phone?`,
          detail: 'Then a plain message there goes to the chat you picked, not to a question that waits. Answer questions with a reply or with the start of the run id, such as 1a2b yes.',
        },
        'No',
        yes,
      );
      if (also === yes) remote.write(place);
      void host().tell(
        'info',

        also === yes
          ? `The remote chat is ${MESSENGERS[id]}, ${place.name} too. Write /sessions there${id === 'telegram' ? '' : ' (without the slash)'} to see your open chats.`
          : 'Done. Choose a remote chat later with Antiphon: Choose the Remote Chat.',
      );
      return true;
    }
    const other = remote?.read();
    const note = other && (other.on !== place.on || other.channel !== place.channel) ? ` The remote chat stays ${MESSENGERS[other.on]}, ${other.name}, for all windows.` : '';
    void host().tell('info', `${MESSENGERS[id]}, ${place.name} is the main chat app of this project now.${note}`);
    return true;
  } catch (err) {
    void host().tell('error', `Could not choose the main chat app: ${errMessage(err)}`);
    return false;
  }
}
