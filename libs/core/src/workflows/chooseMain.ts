import * as vscode from 'vscode';
import { MESSENGERS, type MessengerId } from '@antiphon/shared/messengers/api';
import { connectedIds, pickChat, type Connectable } from '../messengers/pickChat';
import type { RemotePlace } from '@antiphon/core/remote/place';
import { errMessage } from '@antiphon/core/util';
import { ASK_PROJECT, projectPlace } from '@antiphon/core/workflows/askPlaces';
import { keepAsked, shouldAskMain } from '@antiphon/core/workflows/mainChat';

interface Memory {
  recall<T>(key: string): T | undefined;
  remember(key: string, value: unknown): void;
}

const NOT_NOW = 'Not now';
const ONLY_HERE = 'Only in VS Code';

/**
 * Asks once, when more than one chat app is connected and the project has no channel yet.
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
  const pick = await vscode.window.showInformationMessage(
    `${names.join(' and ')} are connected. Which one should Antiphon use to talk to you about this project?`,
    { detail: 'Questions of workflows, notices about failed runs, and runs suspended when VS Code closes go there. A workflow can still choose another channel under Edit.' },
    ...names,
    NOT_NOW,
  );
  const id = connected.find((c) => MESSENGERS[c] === pick);
  return id ? chooseFor(m, messengers, remote, id) : false;
}

/** The command: also to change the main chat app, or to keep the project only in VS Code. True if it changed. */
export async function chooseMainChat(m: Memory, messengers: Connectable, remote: RemotePlace | undefined): Promise<boolean> {
  const connected = await connectedIds(messengers);
  if (!connected.length) {
    void vscode.window.showInformationMessage('Connect Telegram, Slack or Discord on the Connectors page first.');
    return false;
  }
  keepAsked(m, connected);
  const now = projectPlace(m);
  const on = await vscode.window.showQuickPick(
    [
      ...connected.map((id) => ({ label: MESSENGERS[id], id: id as string, description: now?.on === id ? `Now: ${now.name}` : undefined })),
      ...(now ? [{ label: ONLY_HERE, id: 'off', description: 'Nothing about this project is posted outside VS Code' }] : []),
    ],
    { title: 'The main chat app of this project', placeHolder: 'Where Antiphon asks you and tells you about runs' },
  );
  if (!on) return false;
  if (on.id === 'off') {
    m.remember(ASK_PROJECT, undefined);
    void vscode.window.showInformationMessage('This project now asks only in VS Code. Workflows with a channel of their own still use it.');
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
      const also = await vscode.window.showInformationMessage(
        `${MESSENGERS[id]}, ${place.name} is the main chat app of this project now. Also talk to your open chats from there, from your phone?`,
        { detail: 'Then a plain message there goes to the chat you picked, not to a question that waits. Answer questions with a reply or with the start of the run id, such as 1a2b yes.' },
        'No',
        yes,
      );
      if (also === yes) remote.write(place);
      void vscode.window.showInformationMessage(
        also === yes
          ? `The remote chat is ${MESSENGERS[id]}, ${place.name} too. Write /sessions there${id === 'telegram' ? '' : ' (without the slash)'} to see your open chats.`
          : 'Done. Choose a remote chat later with Antiphon: Choose the Remote Chat.',
      );
      return true;
    }
    const other = remote?.read();
    const note = other && (other.on !== place.on || other.channel !== place.channel) ? ` The remote chat stays ${MESSENGERS[other.on]}, ${other.name}, for all windows.` : '';
    void vscode.window.showInformationMessage(`${MESSENGERS[id]}, ${place.name} is the main chat app of this project now.${note}`);
    return true;
  } catch (err) {
    void vscode.window.showErrorMessage(`Could not choose the main chat app: ${errMessage(err)}`);
    return false;
  }
}
