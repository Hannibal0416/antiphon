import * as path from 'node:path';
import * as vscode from 'vscode';
import { testFolder } from '../accounts/tryAgent';
import type { SavedConversation } from '../agents/common/agent';
import { readConfig, voiceConfigDir } from '../config';
import type { Conversation } from '../conversation';
import { errMessage, tilde, timeAgo, workspaceDir } from '../util';

type SessionAction = 'rename' | 'archive' | 'unarchive' | 'delete';

interface SessionItem extends vscode.QuickPickItem {
  session?: SavedConversation; // undefined = new conversation
}

interface SessionButton extends vscode.QuickInputButton {
  action: SessionAction;
}

const sessionButton = (icon: string, tooltip: string, action: SessionAction): SessionButton => ({
  iconPath: new vscode.ThemeIcon(icon),
  tooltip,
  action,
});

/** Two chats must not write to the same conversation. */
export interface OtherChats {
  has(session: string): boolean;
  /** Shows the chat that has it open. False if none has. */
  goTo(session: string): boolean;
}

/**
 * Lets the user pick a Claude Code session from this workspace (or a new one)
 * and attaches the conversation to it. Resolves with the chosen ID, '' for a
 * new conversation, or undefined if cancelled.
 */
export async function pickSession(c: Conversation, autoPickLatest: boolean, elsewhere?: OtherChats): Promise<string | undefined> {
  const here = workspaceDir();
  const { configDir } = readConfig();
  let archived = false;
  let picked: SavedConversation | undefined;
  // Comes back to the list after renaming, archiving or deleting one.
  for (;;) {
    let local: SavedConversation[] = [];
    let others: SavedConversation[] = [];
    try {
      local = await c.saved.list(here, { archived });
      const localIds = new Set(local.map((s) => s.id));
      others = (await c.saved.list(undefined, { archived, limit: 40 })).filter((s) => !localIds.has(s.id) && s.folder !== testFolder());
    } catch (err) {
      void vscode.window.showWarningMessage(`Couldn't read your ${c.agent.name} conversations: ${errMessage(err)}`);
    }
    const latest = autoPickLatest && local.find((s) => !elsewhere?.has(s.id));
    if (latest) {
      picked = latest;
      break;
    }
    const choice = await chooseSession(c, here, configDir, archived, local, others);
    if (!choice) return undefined;
    if (choice === 'toggleArchived') {
      archived = !archived;
      continue;
    }
    if (choice.action && choice.session) {
      try {
        await manageSession(c, choice.session, choice.action);
      } catch (err) {
        void vscode.window.showErrorMessage(`Couldn't ${choice.action} the conversation: ${errMessage(err)}`);
      }
      continue;
    }
    picked = choice.session;
    break;
  }
  if (!picked) {
    c.newSession();
    return '';
  }

  if (elsewhere?.goTo(picked.id)) return undefined;

  const cwd = picked.folder || here;
  await c.attachSession(picked.id, cwd);
  await showHistory(c);
  const where = cwd === here ? '' : ` (working in ${tilde(cwd)})`;
  c.emit('info', `Talking in: ${picked.title}${where}`);
  if (c.agent.can.claudePanel) void vscode.window.showInformationMessage(
    'If this conversation is open in a Claude Code tab, close that tab while you talk. Use "Open in Claude Code" to switch back.',
  );
  return picked.id;
}

type SessionChoice = { session?: SavedConversation; action?: SessionAction } | 'toggleArchived' | undefined;

async function chooseSession(
  c: Conversation,
  here: string,
  configDir: string,
  archived: boolean,
  local: SavedConversation[],
  others: SavedConversation[],
): Promise<SessionChoice> {
  const current = c.currentSessionId;
  const toItem = (s: SavedConversation, showFolder: boolean): SessionItem => {
    const isCurrent = s.id === current;
    const folder = s.folder ? path.basename(s.folder) : '';
    return {
      label: (isCurrent ? '$(mic-filled) ' : '$(comment-discussion) ') + s.title,
      description: [showFolder && folder ? `$(folder) ${folder}` : '', timeAgo(s.lastModified), s.branch].filter(Boolean).join(' · '),
      detail: isCurrent
        ? 'Current voice conversation'
        : activeJustNow(s)
          ? '$(warning) Active just now. If it is still running in a Claude Code tab or terminal, stop it there first.'
          : undefined,
      session: s,
      buttons: [
        ...(c.saved.rename ? [sessionButton('edit', 'Rename', 'rename')] : []),
        ...(isCurrent || !c.saved.delete
          ? []
          : [
              archived ? sessionButton('inbox', 'Unarchive', 'unarchive') : sessionButton('archive', 'Archive', 'archive'),
              sessionButton('trash', 'Delete…', 'delete'),
            ]),
      ],
    };
  };
  const separator = (label: string): SessionItem => ({ label, kind: vscode.QuickPickItemKind.Separator });
  const items: SessionItem[] = archived ? [] : [{ label: '$(add) New conversation', description: `in ${path.basename(here)}` }];
  if (local.length) items.push(separator(`This folder (${path.basename(here)})`), ...local.map((s) => toItem(s, false)));
  if (others.length) items.push(separator('Other folders'), ...others.map((s) => toItem(s, true)));

  const qp = vscode.window.createQuickPick<SessionItem>();
  qp.title = archived
    ? 'Antiphon: archived conversations'
    : `Antiphon: which conversation do you want to talk in? (${c.agent.id === 'claude' ? tilde(voiceConfigDir(configDir)) : c.agent.name})`;
  qp.placeholder = archived && !items.length ? 'Nothing is archived' : `Your ${c.agent.id === 'claude' ? 'Claude Code sessions' : `${c.agent.name} conversations`}, most recent first. Type to filter by title or folder.`;
  qp.items = items;
  qp.matchOnDescription = true;
  if (c.saved.setArchived) qp.buttons = [{ iconPath: new vscode.ThemeIcon(archived ? 'arrow-left' : 'archive'), tooltip: archived ? 'Back' : 'Show archived' }];
  const first = items.find((i) => i.session) ?? items[0];
  if (first) qp.activeItems = [first];
  const choice = await new Promise<SessionChoice>((resolve) => {
    qp.onDidAccept(() => qp.selectedItems[0] && resolve({ session: qp.selectedItems[0].session }));
    qp.onDidTriggerButton(() => resolve('toggleArchived'));
    qp.onDidTriggerItemButton((e) => resolve({ session: e.item.session, action: (e.button as SessionButton).action }));
    qp.onDidHide(() => resolve(undefined));
    qp.show();
  });
  qp.dispose();
  return choice;
}

const activeJustNow = (s: SavedConversation) => Date.now() - s.lastModified < 2 * 60_000;

async function manageSession(c: Conversation, s: SavedConversation, action: SessionAction): Promise<void> {
  const name = s.title;
  if (action === 'rename') {
    const title = (await vscode.window.showInputBox({ title: 'Rename conversation', value: name, ignoreFocusOut: true }))?.trim();
    if (title && title !== name) await c.saved.rename?.(s.id, title, s.folder);
    return;
  }
  if (action !== 'delete') return c.saved.setArchived?.(s.id, action === 'archive', s.folder);
  const go = 'Delete';
  const answer = await vscode.window.showWarningMessage(
    `Delete “${name}”?`,
    {
      modal: true,
      detail: `It is deleted for good, also from Claude Code. Your files are not touched. To only hide it, archive it instead.${
        activeJustNow(s) ? '\n\nIt was active just now and may still be open in Claude Code.' : ''
      }`,
    },
    go,
  );
  if (answer === go) await c.saved.delete?.(s.id, s.folder);
}

/** Fills the panel with what was said so far. */
export async function showHistory(c: Conversation): Promise<void> {
  const id = c.currentSessionId;
  if (!id) return;
  try {
    for (const line of await c.saved.history(id, c.workingDir)) c.emit('history', line);
  } catch {
    // history is just a convenience
  }
}
