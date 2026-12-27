import * as vscode from 'vscode';
import { MESSENGERS, type MessengerId } from '@antiphon/shared/messengers/api';
import { connectedIds, pickChat, type Connectable } from '../messengers/pickChat';
import { errMessage } from '@antiphon/core/util';
import type { RemotePlace } from '@antiphon/core/remote/place';

/**
 * Chooses the remote chat: a messenger that is connected, one of its chats, and the one person whose messages count there.
 * In Telegram that is the private chat with the bot, which only that person can write in.
 */
export async function chooseRemoteChat(store: RemotePlace, messengers: Connectable): Promise<void> {
  const now = store.read();
  const connected = await connectedIds(messengers);
  if (!connected.length) {
    void vscode.window.showInformationMessage('Connect Telegram, Slack or Discord on the Connectors page first.');
    return;
  }
  const OFF = 'off';
  const on = await vscode.window.showQuickPick(
    [
      ...connected.map((id) => ({ label: MESSENGERS[id], id, description: id === 'telegram' ? 'Best: the private chat with your bot' : undefined })),
      ...(now ? [{ label: 'Stop the remote chat', id: OFF, description: `Now: ${MESSENGERS[now.on]}, ${now.name}` }] : []),
    ],
    { title: 'Talk to your open chats from', placeHolder: 'Where you write to your chats, and get their answers' },
  );
  if (!on) return;
  if (on.id === OFF) {
    store.write(undefined);
    void vscode.window.showInformationMessage('The remote chat is off.');
    return;
  }
  const id = on.id as MessengerId;
  try {
    const place = await pickChat(await messengers[id].api(), id, { chat: `Which ${MESSENGERS[id]} chat?`, person: 'Whose messages count there? Only that person can talk to your chats.' });
    if (!place) return;
    store.write(place);
    void vscode.window.showInformationMessage(`The remote chat is ${MESSENGERS[id]}, ${place.name}. Write /sessions there${id === 'telegram' ? '' : ' (without the slash)'} to see your open chats.`);
  } catch (err) {
    void vscode.window.showErrorMessage(`Could not choose the remote chat: ${errMessage(err)}`);
  }
}
