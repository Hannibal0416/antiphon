import * as os from 'node:os';
import type { HistoryLine, SavedConversations } from '../common/agent';
import { isHelperTitle } from '../common/helpers';
import { withoutStartBlocks } from '../common/startBlocks';
import { stripModeNote } from '../common/modeNotes';
import { stripEditorNotes } from '../../editor/editorContext';
import { explain, hello, type Profile } from './acpSession';
import { Connection, unknownMethod } from './connection';
import { isHelper } from '../common/helperSessions';
import type { SessionInfo, Update } from './protocol';

const clean = (text: string) => stripModeNote(stripEditorNotes(text).trimStart()).trim();

/** The conversations an agent keeps, read by asking the agent itself. */
export function acpConversations(profile: Profile): SavedConversations {
  /** Starts the agent for one question. */
  async function ask<T>(method: string, params: unknown, cwd: string, updated: (u: Update, sessionId: string) => void = () => {}): Promise<T> {
    const c = new Connection({
      request: async (m) => {
        throw unknownMethod(m);
      },
      notified: (m, p) => m === 'session/update' && updated((p as { update: Update }).update, (p as { sessionId: string }).sessionId),
      closed: () => {},
    });
    try {
      await c.open(profile.command, cwd);
      await c.request('initialize', hello(profile));
      return await c.request<T>(method, params);
    } catch (err) {
      throw explain(err, profile);
    } finally {
      void c.close();
    }
  }

  return {
    async list(folder, { archived = false, limit = 30 } = {}) {
      if (archived) return [];
      const { sessions } = await ask<{ sessions: SessionInfo[] }>('session/list', folder ? { cwd: folder } : {}, folder ?? os.homedir());
      return sessions
        .filter((s) => !isHelperTitle(s.title ?? undefined) && !(profile.ownTitles && isHelper(s.sessionId)))
        .map((s) => ({
          id: s.sessionId,
          title:
            clean(s.title ?? '')
              // Until it has a title of its own, some give the start of the first message, with our note.
              .replace(/\s*<(?:voice_conversation|permission_mode)>.*$/s, '')
              .replace(/\s+/g, ' ')
              .slice(0, 120) || 'Untitled conversation',
          folder: s.cwd,
          lastModified: Date.parse(s.updatedAt ?? '') || 0,
        }))
        .sort((a, b) => b.lastModified - a.lastModified)
        .slice(0, limit);
    },
    async history(id, folder, max = 60) {
      const lines: HistoryLine[] = [];
      let last: string | undefined;
      let calls = 0;
      await ask('session/load', { sessionId: id, cwd: folder, mcpServers: [] }, folder, (u, from) => {
        if (u.sessionUpdate !== 'user_message_chunk' && u.sessionUpdate !== 'agent_message_chunk') {
          if (u.sessionUpdate === 'tool_call') {
            last = undefined;
            calls++;
          }
          return;
        }
        if (from !== id || profile.subagents.from(u)) return;
        const role = u.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant';
        const text = u.content.text ?? '';
        const label = u.messageId ?? (profile.unlabelled ? `after ${calls}` : undefined);
        if (role === 'assistant' && !label) return; // from the program, not the model
        const key = role === 'user' ? role : label;
        if (key === last) lines.at(-1)!.text += role === 'user' ? `\n${text}` : text;
        else lines.push({ id: String(lines.length), role, text });
        last = key;
      });
      return lines
        .map((l) => ({ ...l, text: withoutStartBlocks(clean(l.text)).trim() }))
        .filter((l) => l.text)
        .slice(-max);
    },
  };
}
