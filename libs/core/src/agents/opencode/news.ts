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
  action: string;
  resources: string[];
  input?: Record<string, unknown>;
}

/** What our plugin says about a question that OpenCode would not have asked by itself. */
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

/** Whose question it is, and what it is about if a script asks. */
export function opencodeAsked(t: ToolInfo): Partial<ToolInfo> & { from?: string } {
  const from = t._meta?.['opencode/child-session']?.id;
  const r = raised(t);
  const kind = KINDS[r?.action ?? t.name ?? ''];
  if (t.name !== 'execute' || !r) return { from, ...(kind && { kind }) };
  return { from, title: r.action, kind: kind ?? 'other', rawInput: { ...r.input, variant: r.action } };
}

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
