import * as os from 'node:os';
import { errMessage } from '../../util';
import type { HistoryLine, SavedConversations } from '../common/agent';
import { isHelperTitle } from '../common/helpers';
import { withoutStartBlocks } from '../common/startBlocks';
import { stripModeNote } from '../common/modeNotes';
import { stripEditorNotes } from '../../editor/editorNote';
import { explain, greet, openSession, type Profile, type Request } from './acpSession';
import { copyCheckpoints, sentFrom, sentIds } from './checkpoints';
import { Connection, unknownMethod } from './connection';
import { isHelper } from '../common/helperSessions';
import type { SessionInfo, Update } from './protocol';

const clean = (text: string) => stripModeNote(stripEditorNotes(text).trimStart()).trim();

/** Codex tells nothing again about a conversation that is open while a command of it runs in the background. */
const HELD_UP = /while background terminals are running/;

/** What was said, with what the agent calls it. */
interface Said {
  role: 'user' | 'assistant';
  text: string;
  messageId?: string;
  promptIndex?: number;
  cursor?: string;
}

/** Puts what an agent tells again about a saved conversation together to messages. */
class Replay {
  readonly said: Said[] = [];
  private last: string | undefined;
  private calls = 0;

  constructor(
    private readonly id: string,
    private readonly profile: Profile,
  ) {}

  updated(u: Update, from: string): void {
    if (from !== this.id) return;
    if (u.sessionUpdate === 'cursor_update') {
      const { messageId, position } = u.anchor ?? {};
      const at = position === 'before' && messageId && this.said.find((s) => s.messageId === messageId);
      if (at) at.cursor = u.cursorId;
      return;
    }
    if (u.sessionUpdate !== 'user_message_chunk' && u.sessionUpdate !== 'agent_message_chunk') {
      if (u.sessionUpdate === 'tool_call') {
        this.last = undefined;
        this.calls++;
      }
      return;
    }
    if (this.profile.subagents.from(u)) return;
    const role = u.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant';
    const text = u.content.text ?? '';
    const { messageId, _meta } = u;
    const promptIndex = _meta?.promptIndex;
    const label = messageId ?? (role === 'user' ? promptIndex : this.profile.unlabelled ? `after ${this.calls}` : undefined);
    if (role === 'assistant' && label === undefined) return; // from the program, not the model
    const key = `${role} ${label}`;
    if (key === this.last) this.said.at(-1)!.text += role === 'user' ? `\n${text}` : text;
    else this.said.push({ role, text, messageId, promptIndex });
    this.last = key;
  }
}

/** The conversations an agent keeps, read by asking the agent itself. */
export function acpConversations(profile: Profile): SavedConversations {
  /** Starts the agent for a few questions. */
  async function talk<T>(cwd: string, ask: (request: Request) => Promise<T>, updated: (u: Update, sessionId: string) => void = () => {}, untilSaved = false): Promise<T> {
    const c = new Connection({
      request: async (m) => {
        throw unknownMethod(m);
      },
      notified: (m, p) => m === 'session/update' && updated((p as { update: Update }).update, (p as { sessionId: string }).sessionId),
      closed: () => {},
    });
    try {
      await c.open(profile.command, cwd);
      await greet(c, profile);
      return await ask((method, params) => c.request(method, params));
    } catch (err) {
      throw explain(err, profile);
    } finally {
      const closed = c.close();
      if (untilSaved) await closed;
    }
  }

  /** About one conversation. If it is open here, the agent may not let anybody else read it. */
  const talkAbout = async <T>(id: string, cwd: string, ask: (request: Request) => Promise<T>, updated: (u: Update, sessionId: string) => void, untilSaved = false): Promise<T> => {
    const open = openSession(id);
    return open ? open.about(ask, updated) : talk(cwd, ask, updated, untilSaved);
  };

  const load = (request: Request, id: string, cwd: string) => request('session/load', { sessionId: id, cwd, mcpServers: [] });
  /** Our IDs for the messages of the user, and their places for those that were not sent from here. */
  const idsOf = (id: string, said: Said[]): string[] => {
    const users = said.filter((s) => s.role === 'user');
    const ids = sentIds(
      id,
      users.map((s) => clean(s.text)),
      clean,
    );
    return said.map((s, i) => (s.role === 'user' ? ids[users.indexOf(s)] : undefined) ?? String(i));
  };

  return {
    async list(folder, { archived = false, limit = 30 } = {}) {
      if (archived) return [];
      const { sessions } = await talk(folder ?? os.homedir(), (request) => request<{ sessions: SessionInfo[] }>('session/list', folder ? { cwd: folder } : {}));
      return sessions
        .filter((s) => !s._meta?.['opencode/child-session'] && !isHelperTitle(s.title ?? undefined) && !(profile.ownTitles && isHelper(s.sessionId)))
        .map((s) => ({
          id: s.sessionId,
          title:
            clean(s.title ?? '')
              // Until it has a title of its own, some give the start of the first message, with our note.
              .replace(/\s*<(?:voice_conversation|permission_mode|antiphon_tools)>.*$/s, '')
              .replace(/\s+/g, ' ')
              .slice(0, 120) || 'Untitled conversation',
          folder: s.cwd,
          lastModified: Date.parse(s.updatedAt ?? '') || 0,
        }))
        .sort((a, b) => b.lastModified - a.lastModified)
        .slice(0, limit);
    },
    async history(id, folder, max = 60) {
      const replay = new Replay(id, profile);
      try {
        await talkAbout(
          id,
          folder,
          (request) => load(request, id, folder),
          (u, from) => replay.updated(u, from),
        );
      } catch (err) {
        if (!HELD_UP.test(errMessage(err))) throw err;
        // These are the messages that code can be rewound to.
        return sentFrom(id)
          .map((s): HistoryLine => ({ id: s.id, role: 'user', text: clean(s.text) }))
          .filter((l) => l.text)
          .slice(-max);
      }
      const { said } = replay;
      const ids = idsOf(id, said);
      return said
        .map((s, i): HistoryLine => ({ id: ids[i], role: s.role, text: withoutStartBlocks(clean(s.text)).trim() }))
        .filter((l) => l.text)
        .slice(-max);
    },
    async fork(id, folder, beforeId) {
      const replay = new Replay(id, profile);
      const { said } = replay;
      const copied = await talkAbout(
        id,
        folder,
        async (request) => {
          // It is open already in the program that has it, and a copy of all needs no more.
          if (beforeId || !openSession(id)) {
            await load(request, id, folder).catch((err) => {
              throw HELD_UP.test(errMessage(err)) ? new Error(`${profile.name} can't end a copy at a message while a command runs in the background. Stop the command first`) : err;
            });
            await new Promise(setImmediate); // what it says right behind its answer
          }
          if (!beforeId) return { id: await profile.copy(request, id, folder), text: '' };
          const at = idsOf(id, said).indexOf(beforeId);
          if (said[at]?.role !== 'user') throw new Error("that message can't be found in the saved conversation");
          const { text, cursor, promptIndex, messageId } = said[at];
          const before = said.slice(0, at);
          if (!before.some((s) => s.role === 'user')) return { text: clean(text) };
          const sameLater = said.slice(at + 1).filter((s) => s.role === 'user' && s.text === text).length;
          const lastReply = before.filter((s) => s.role === 'assistant').at(-1)?.messageId;
          return { id: await profile.copy(request, id, folder, { text, cursor, promptIndex, messageId, sameLater, lastReply }), text: clean(text) };
        },
        (u, from) => replay.updated(u, from),
        true,
      );
      if (copied.id) copyCheckpoints(id, copied.id, beforeId);
      return copied;
    },
  };
}

/** For agents with the protocol's own way to copy a conversation, which may need more to end it at some message. */
export async function sessionFork(request: Request, id: string, cwd: string, more: object = {}): Promise<string> {
  const { sessionId } = await request<{ sessionId: string }>('session/fork', { sessionId: id, cwd, mcpServers: [], ...more });
  return sessionId;
}

/** Said before a message can be told apart from the one before it, as when it was said into a turn that went on. */
export const NO_PLACE = "the agent doesn't have a place to copy the conversation up to there. Choose an earlier message";
