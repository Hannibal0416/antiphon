import { MESSENGERS, type MessengerId } from '@antiphon/shared/messengers/api';
import { connectedIds, pickChat, type Connectable } from '../messengers/pickChat';
import { host, pickOne } from '../host';
import { errMessage } from '../util';
import type { RemotePlace } from './place';

/**
 * Chooses the remote chat: a messenger that is connected, one of its chats, and the one person whose messages count there.
 * In Telegram that is the private chat with the bot, which only that person can write in.
 */
export async function chooseRemoteChat(store: RemotePlace, messengers: Connectable): Promise<void> {
  const now = store.read();
  const connected = await connectedIds(messengers);
  if (!connected.length) {
    void host().tell('info', 'Connect Telegram, Slack or Discord on the Connectors page first.');
    return;
  }
  const OFF = 'off';
  const on = await pickOne(
    [
      ...connected.map((id) => ({ label: MESSENGERS[id], id: id as string, description: id === 'telegram' ? 'Best: the private chat with your bot' : undefined })),
      ...(now ? [{ label: 'Stop the remote chat', id: OFF, description: `Now: ${MESSENGERS[now.on]}, ${now.name}` }] : []),
    ],
    { title: 'Talk to your open chats from', placeHolder: 'Where you write to your chats, and get their answers' },
  );
  if (!on) return;
  if (on.id === OFF) {
    store.write(undefined);
    void host().tell('info', 'The remote chat is off.');
    return;
  }
  const id = on.id as MessengerId;
  try {
    const place = await pickChat(await messengers[id].api(), id, { chat: `Which ${MESSENGERS[id]} chat?`, person: 'Whose messages count there? Only that person can talk to your chats.' });
    if (!place) return;
    store.write(place);
    void host().tell('info', `The remote chat is ${MESSENGERS[id]}, ${place.name}. Write /sessions there${id === 'telegram' ? '' : ' (without the slash)'} to see your open chats.`);
  } catch (err) {
    void host().tell('error', `Could not choose the remote chat: ${errMessage(err)}`);
  }
}
