import * as vscode from 'vscode';
import { MESSENGERS, type Messenger, type MessengerId } from '../messengers/api';
import { errMessage } from '../util';
import type { RemotePlace } from './place';

/**
 * Chooses the remote chat: a messenger that is connected, one of its chats, and the one person whose messages count there.
 * In Telegram that is the private chat with the bot, which only that person can write in.
 */
export async function chooseRemoteChat(store: RemotePlace, messengers: Record<MessengerId, { account(): Promise<unknown>; api(): Promise<Messenger> }>): Promise<void> {
  const now = store.read();
  const connected: MessengerId[] = [];
  for (const id of Object.keys(MESSENGERS) as MessengerId[]) if (await messengers[id].account().catch(() => undefined)) connected.push(id);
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
    const api = await messengers[id].api();
    const channels = await api.channels();
    if (!channels.length) {
      void vscode.window.showInformationMessage(id === 'telegram' ? 'Open the chat with your bot in Telegram, press Start, and try again.' : `The ${MESSENGERS[id]} app sees no channels yet.`);
      return;
    }
    const channel = await vscode.window.showQuickPick(channels.map((c) => ({ label: c.name, id: c.id })), { title: `Which ${MESSENGERS[id]} chat?` });
    if (!channel) return;
    const people = await api.members(channel.id);
    const person = people.length === 1 ? { label: people[0].name, id: people[0].id } : await vscode.window.showQuickPick(people.map((p) => ({ label: p.name, id: p.id })), { title: 'Whose messages count there? Only that person can talk to your chats.' });
    if (!person) return;
    store.write({ on: id, channel: channel.id, name: channel.label, person: person.id, personName: person.label });
    void vscode.window.showInformationMessage(`The remote chat is ${MESSENGERS[id]}, ${channel.label}. Write /sessions there${id === 'telegram' ? '' : ' (without the slash)'} to see your open chats.`);
  } catch (err) {
    void vscode.window.showErrorMessage(`Could not choose the remote chat: ${errMessage(err)}`);
  }
}
