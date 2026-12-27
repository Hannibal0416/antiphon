import * as vscode from 'vscode';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import { MESSENGERS, type Messenger, type MessengerId } from '@antiphon/shared/messengers/api';

export type Connectable = Record<MessengerId, { account(): Promise<unknown>; api(): Promise<Messenger> }>;

/** The chat apps that are connected now, in the order of the Connectors page. */
export async function connectedIds(messengers: Connectable): Promise<MessengerId[]> {
  const ids: MessengerId[] = [];
  for (const id of Object.keys(MESSENGERS) as MessengerId[]) if (await messengers[id].account().catch(() => undefined)) ids.push(id);
  return ids;
}

/**
 * One chat of a connected messenger, and the one person whose messages count there.
 * In Telegram that is the private chat with the bot, which only that person can write in. Undefined if the user stopped.
 */
export async function pickChat(api: Messenger, id: MessengerId, titles: { chat: string; person: string }): Promise<AskPlace | undefined> {
  const channels = await api.channels();
  if (!channels.length) {
    void vscode.window.showInformationMessage(id === 'telegram' ? 'Open the chat with your bot in Telegram, press Start, and try again.' : `The ${MESSENGERS[id]} app sees no channels yet.`);
    return undefined;
  }
  const channel = await vscode.window.showQuickPick(
    channels.map((c) => ({ label: c.name, id: c.id })),
    { title: titles.chat },
  );
  if (!channel) return undefined;
  const people = await api.members(channel.id);
  const person =
    people.length === 1
      ? { label: people[0].name, id: people[0].id }
      : await vscode.window.showQuickPick(
          people.map((p) => ({ label: p.name, id: p.id })),
          { title: titles.person },
        );
  if (!person) return undefined;
  return { on: id, channel: channel.id, name: channel.label, person: person.id, personName: person.label };
}
