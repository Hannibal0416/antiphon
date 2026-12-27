import * as path from 'node:path';
import { testFolder } from '../accounts/tryAgent';
import type { SavedConversation } from '../agents/common/agent';
import { readConfig, voiceConfigDir } from '../config';
import type { Conversation } from '../conversation';
import { host, type Choice, type ListButton } from '../host';
import { errMessage, tilde, timeAgo, workspaceDir } from '../util';

type SessionAction = 'rename' | 'archive' | 'unarchive' | 'delete';

interface SessionItem extends Choice {
  session?: SavedConversation; // undefined = new conversation
}

const sessionButton = (icon: string, tooltip: string, id: SessionAction): ListButton => ({ id, icon, tooltip });

/** Two chats must not write to the same conversation. */
export interface OtherChats {
  has(session: string): boolean;
  /** The app of another window that has it. */
  where(session: string): string | undefined;
  /** Shows the chat that has it open. False if none has. */
  goTo(session: string, folder: string): Promise<boolean>;
  /** What the user writes meanwhile waits until this is done. */
  opening(work: () => Promise<void>): Promise<void>;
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
      void host().tell('warning', `Couldn't read your ${c.agent.name} conversations: ${errMessage(err)}`);
    }
    const latest = autoPickLatest && local.find((s) => !elsewhere?.has(s.id));
    if (latest) {
      picked = latest;
      break;
    }
    const choice = await chooseSession(c, here, configDir, archived, local, others, elsewhere);
    if (!choice) return undefined;
    if (choice === 'toggleArchived') {
      archived = !archived;
      continue;
    }
    if (choice.action && choice.session) {
      try {
        await manageSession(c, choice.session, choice.action);
      } catch (err) {
        void host().tell('error', `Couldn't ${choice.action} the conversation: ${errMessage(err)}`);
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

  const cwd = picked.folder || here;
  if (await elsewhere?.goTo(picked.id, cwd)) return undefined;

  const { id } = picked;
  const open = async () => {
    await c.attachSession(id, cwd);
    await showHistory(c);
  };
  await (elsewhere ? elsewhere.opening(open) : open());
  const where = cwd === here ? '' : ` (working in ${tilde(cwd)})`;
  c.emit('info', `Talking in: ${picked.title}${where}`);
  if (c.agent.can.claudePanel && host().app.has.claudePanel)
    void host().tell('info', 'If this conversation is open in a Claude Code tab, close that tab while you talk. Use "Open in Claude Code" to switch back.');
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
  elsewhere?: OtherChats,
): Promise<SessionChoice> {
  const current = c.currentSessionId;
  const toItem = (s: SavedConversation, showFolder: boolean): SessionItem => {
    const isCurrent = s.id === current;
    const where = elsewhere?.where(s.id);
    const folder = s.folder ? path.basename(s.folder) : '';
    return {
      label: s.title,
      icon: isCurrent ? (host().app.has.voice ? 'mic-filled' : 'arrow-right') : 'comment-discussion',
      description: [showFolder && folder ? `$(folder) ${folder}` : '', timeAgo(s.lastModified), s.branch].filter(Boolean).join(' · '),
      detail: isCurrent
        ? host().app.has.voice
          ? 'Current voice conversation'
          : 'Open in this chat'
        : where
          ? `$(link) Open in ${where}. You can use it in both.`
          : activeJustNow(s)
            ? '$(warning) Active just now. If it is still running in a Claude Code tab or terminal, stop it there first.'
            : undefined,
      session: s,
      buttons: [
        ...(c.saved.rename ? [sessionButton('edit', 'Rename', 'rename')] : []),
        ...(isCurrent || !c.saved.delete
          ? []
          : [archived ? sessionButton('inbox', 'Unarchive', 'unarchive') : sessionButton('archive', 'Archive', 'archive'), sessionButton('trash', 'Delete…', 'delete')]),
      ],
    };
  };
  const separator = (label: string): SessionItem => ({ label, heading: true });
  const items: SessionItem[] = archived ? [] : [{ label: 'New conversation', icon: 'add', description: `in ${path.basename(here)}` }];
  if (local.length) items.push(separator(`This folder (${path.basename(here)})`), ...local.map((s) => toItem(s, false)));
  if (others.length) items.push(separator('Other folders'), ...others.map((s) => toItem(s, true)));

  const title = archived ? 'Antiphon: archived conversations' : `Antiphon: which conversation do you want to talk in? (${c.agent.id === 'claude' ? tilde(voiceConfigDir(configDir)) : c.agent.name})`;
  const placeHolder =
    archived && !items.length
      ? 'Nothing is archived'
      : `Your ${c.agent.id === 'claude' ? 'Claude Code sessions' : `${c.agent.name} conversations`}, most recent first. Type to filter by title or folder.`;
  const choice = await host().pick(items, {
    title,
    placeHolder,
    matchOnDescription: true,
    buttons: c.saved.setArchived ? [{ id: 'toggleArchived', icon: archived ? 'arrow-left' : 'archive', tooltip: archived ? 'Back' : 'Show archived' }] : [],
    active: items.find((i) => i.session) ?? items[0],
  });
  if (!choice) return undefined;
  if (!choice.item) return 'toggleArchived';
  return { session: choice.item.session, action: choice.button as SessionAction | undefined };
}

const activeJustNow = (s: SavedConversation) => Date.now() - s.lastModified < 2 * 60_000;

async function manageSession(c: Conversation, s: SavedConversation, action: SessionAction): Promise<void> {
  const name = s.title;
  if (action === 'rename') {
    const title = (await host().askText('Rename conversation', name))?.trim();
    if (title && title !== name) await c.saved.rename?.(s.id, title, s.folder);
    return;
  }
  if (action !== 'delete') return c.saved.setArchived?.(s.id, action === 'archive', s.folder);
  const go = 'Delete';
  const answer = await host().ask(
    'warning',
    {
      text: `Delete “${name}”?`,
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
