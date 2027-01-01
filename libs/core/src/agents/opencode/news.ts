import type { News } from '../acp/acpSession';
import type { ToolInfo, Update } from '../acp/protocol';

/** What OpenCode adds to the protocol, as version 2.7 does it. */

interface ChildNews {
  childSessionId: string;
  parentSessionId: string;
  title?: string;
  type: 'status' | 'update';
  status?: 'created' | 'running' | 'completed' | 'interrupted' | 'failed';
  error?: { message?: string };
  update?: Update;
}

/** It only sends news of subagents, also after the turn, to those who say that they understand them. */
export const OPENCODE_UNDERSTOOD = { _meta: { 'opencode/child-session-updates': true } };

const ENDS = { completed: 'end_turn', interrupted: 'cancelled', failed: 'failed' };

/** Subagents have sessions of their own, but all news comes with the ID of the main one. */
export function opencodeNews(method: string, params: unknown): News | undefined {
  if (method !== 'opencode/session/child_update') return undefined;
  const c = params as ChildNews;
  if (c.type === 'update') return { update: c.update, from: c.childSessionId };
  const child = { sessionUpdate: 'subagent_update' as const, sessionId: c.childSessionId, title: c.title };
  const ended = c.status && c.status in ENDS ? ENDS[c.status as keyof typeof ENDS] : undefined;
  const state = ended ? { state: 'idle', stopReason: ended, ...(c.error?.message && { problem: c.error.message }) } : { state: 'running' };
  return { update: { ...child, state }, from: c.parentSessionId };
}

/** A new call doesn't say yet what it is for. */
export const withoutInput = ({ status, rawInput }: ToolInfo) => status === 'pending' && typeof rawInput === 'object' && Object.keys(rawInput).every((k) => k === 'cwd');

interface Raised {
  question: number;
  /** OpenCode would not have asked this by itself. */
  isOurs: boolean;
  /** A tool of a plugin, which can have any name, also one of OpenCode's. */
  tool?: string;
  action: string;
  resources: string[];
  /** What the tool is given, if that is known. The files of an edit come with the question itself. */
  input?: Record<string, unknown>;
}

/** What our plugin says about a question. */
export function raised({ content }: ToolInfo): Raised | undefined {
  for (const c of content ?? []) {
    if (c.type !== 'content' || !c.content.text?.startsWith('{"antiphon":')) continue;
    try {
      return JSON.parse(c.content.text).antiphon;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const KINDS: Record<string, string> = { webfetch: 'fetch', websearch: 'fetch' };

/** Whose question it is, and what it is about. From a script, OpenCode only says which script it is. */
export function opencodeAsked(t: ToolInfo): Partial<ToolInfo> & { from?: string } {
  const from = t._meta?.['opencode/child-session']?.id;
  const r = raised(t);
  const given = typeof t.rawInput === 'object' ? t.rawInput : {};
  if (r?.tool) return { from, title: r.tool, kind: 'other', rawInput: { ...shown(r.input ?? {}), variant: r.tool } };
  if (t.name === 'execute' && r) {
    if (t.content?.some((c) => c.type === 'diff')) return { from, kind: 'edit', title: undefined, rawInput: {} };
    // It may never ask without saying what about.
    const input = r.input ?? { for: r.resources, ...given };
    const title = [r.action, ...lasting(r.input ?? {})].join(', ');
    return { from, title, kind: KINDS[r.action] ?? 'other', rawInput: { ...shown(input), variant: r.action } };
  }
  const kind = KINDS[t.name ?? ''];
  if (kind) return { from, kind };
  if (t.kind === 'execute' && lasting(given).length) return { from, title: lasting(given).join(', ') };
  // Antiphon reads the input of its own tools.
  if (t.kind === 'other' && !t.name?.startsWith('antiphon-')) return { from, rawInput: { ...given, variant: t.name } };
  return { from };
}

/** What nobody would expect of a command. */
const lasting = ({ persistent, background }: Record<string, unknown>) => (persistent ? ['it goes on when the chat is closed'] : background ? ['it goes on in the background'] : []);

/** Otherwise a command is taken for what the whole question is about. */
const shown = ({ command, ...rest }: Record<string, unknown>) => (command === undefined ? rest : { runs: command, ...rest });

/** The name of a tool is that of its MCP server and its own. Names of our servers have no "_". */
export function opencodeTool(t: ToolInfo): { server: unknown; tool: unknown; input: unknown } | undefined {
  const nested = t.name === 'execute' ? raised(t) : undefined;
  const [, server, tool] = /^((?:antiphon|workflow)-[^_]+)_(.+)$/.exec(nested?.action ?? t.name ?? '') ?? [];
  return server ? { server, tool, input: nested ? nested.input : t.rawInput } : undefined;
}

/** The result of a command that goes on in the background. */
export function opencodeMoved({ rawOutput }: ToolInfo): { id?: string } | undefined {
  const { status, shellID } = rawOutput?.metadata ?? {};
  return status === 'running' && typeof shellID === 'string' ? { id: shellID } : undefined;
}
