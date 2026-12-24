import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ForkSessionResult, SDKSessionInfo, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { HistoryLine, SavedConversation, SavedConversations } from '../common/agent';
import { isHelper } from '../common/helperSessions';
import { stripModeNote } from '../common/modeNotes';
import { claudeEnv } from '../../config';
import { stripEditorNotes } from '../../editor/editorContext';
import { loadSdk, sdkPath } from './sdk';

/**
 * Claude Code (terminal, VS Code panel, and this extension) stores every
 * session under <config folder>/projects/<workspace>. These helpers read that store
 * through the Agent SDK so voice can continue the same conversations.
 */

type Method =
  | 'archiveSession'
  | 'deleteSession'
  | 'forkSession'
  | 'getSessionMessages'
  | 'listSessions'
  | 'renameSession'
  | 'unarchiveSession';

/** Calls an SDK session function, in a helper process if another config folder is wanted. */
async function call<T>(method: Method, args: unknown[], configDir: string): Promise<T> {
  const env = claudeEnv(configDir);
  if (!env) {
    const sdk = await loadSdk();
    return (sdk[method] as (...a: unknown[]) => Promise<unknown>)(...args) as Promise<T>;
  }
  const sdk = pathToFileURL(await sdkPath()).href;
  const helper = path.join(__dirname, '..', 'helpers', 'sessions.mjs');
  return new Promise<T>((resolve, reject) => {
    execFile(
      process.execPath,
      [helper, JSON.stringify({ sdk, method, args })],
      // VS Code's own binary acts as plain Node with this variable.
      { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 256 * 1024 * 1024, timeout: 30_000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr.trim().split('\n').pop() || err.message));
        try {
          resolve(JSON.parse(stdout) as T);
        } catch (e) {
          reject(e);
        }
      },
    );
  });
}

/** The conversations of one account folder; '' = the one Claude Code uses. */
export function savedConversations(configDir: string): Required<SavedConversations> {
  return {
    async list(folder, { archived = false, limit = 30 } = {}) {
      const sessions = await call<SDKSessionInfo[]>('listSessions', [{ dir: folder, limit, includeProgrammatic: true }], configDir);
      return sessions
        .filter((s) => !!s.archived === archived && !isHelper(s.sessionId))
        .sort((a, b) => b.lastModified - a.lastModified)
        .map(toSaved);
    },
    history: (id, folder, max) => recentHistory(id, folder, configDir, max),
    fork: (id, folder, beforeId) => forkSession(id, folder, configDir, beforeId),
    rename: (id, title, dir) => call('renameSession', [id, title, { dir }], configDir),
    setArchived: (id, on, dir) => call(on ? 'archiveSession' : 'unarchiveSession', [id, { dir }], configDir),
    delete: (id, dir) => call('deleteSession', [id, { dir }], configDir),
  };
}

const toSaved = (s: SDKSessionInfo): SavedConversation => ({
  id: s.sessionId,
  title: stripEditorNotes(s.customTitle || s.summary || s.firstPrompt || 'Untitled session').replace(/\s+/g, ' ').slice(0, 120),
  folder: s.cwd,
  branch: s.gitBranch,
  lastModified: s.lastModified,
});

async function forkSession(id: string, cwd: string, configDir: string, beforeId?: string): Promise<{ id?: string; text: string }> {
  let upToMessageId: string | undefined;
  let text = '';
  if (beforeId) {
    const messages = await call<SessionMessage[]>('getSessionMessages', [id, { dir: cwd }], configDir);
    const i = messages.findIndex((m) => m.uuid === beforeId);
    if (i < 0) throw new Error("that message can't be found in the saved session");
    text = shownText(messages[i]);
    if (i === 0) return { text };
    upToMessageId = messages[i - 1].uuid;
  }
  const fork = await call<ForkSessionResult>('forkSession', [id, { dir: cwd, upToMessageId }], configDir);
  return { id: fork.sessionId, text };
}

async function recentHistory(sessionId: string, cwd: string, configDir: string, max = 60): Promise<HistoryLine[]> {
  const messages = await call<SessionMessage[]>('getSessionMessages', [sessionId, { dir: cwd }], configDir);
  const lines: HistoryLine[] = [];
  for (const m of messages) {
    if (m.parent_tool_use_id) continue;
    if (m.type !== 'user' && m.type !== 'assistant') continue;
    const text = shownText(m);
    if (!text) continue;
    // Skip injected context (system reminders, command output) on user turns.
    if (m.type === 'user' && /^<[a-z-]+>/.test(text)) continue;
    lines.push({ id: m.uuid, role: m.type, text });
  }
  return lines.slice(-max);
}

/** A message without the notes this extension adds. */
function shownText(m: SessionMessage): string {
  return stripModeNote(stripEditorNotes(textOf((m.message as { content?: unknown } | undefined)?.content)));
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is { type: 'text'; text: string } => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}
