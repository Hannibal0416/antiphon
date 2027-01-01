import type { AskUser, News } from '../acp/acpSession';
import { askedPlan, askedQuestions, type Asked } from '../acp/asked';
import { rpcError } from '../acp/connection';
import type { ToolInfo } from '../acp/protocol';

/** What Grok Build adds to the protocol, as version 1.0.116 does it. Its names begin with "_x.ai/". */

interface SessionNews {
  sessionUpdate: string;
  child_session_id?: string;
  subagent_type?: string;
  description?: string;
  status?: string;
  error?: { code: number; message: string; data?: unknown };
  tasks?: { command?: string; status?: string }[];
}

/** Subagents, commands in the background, and messages and turns that end. A turn that Grok began by itself has no other end. */
export function grokNews(method: string, params: unknown): News | undefined {
  if (method !== '_x.ai/session_notification') return undefined;
  const u = (params as { update?: SessionNews }).update;
  if (u?.sessionUpdate === 'turn_completed') return { turnEnded: true, failed: u.error && rpcError(u.error) };
  if (u?.sessionUpdate === 'response_completed') return { messageEnded: true };
  if (u?.sessionUpdate === 'background_tasks') return { commands: (u.tasks ?? []).filter((t) => t.status === 'running').map((t) => t.command ?? '') };
  if (!u?.child_session_id) return undefined;
  const child = { sessionUpdate: 'subagent_update' as const, sessionId: u.child_session_id };
  if (u.sessionUpdate === 'subagent_spawned') return { update: { ...child, title: u.description, description: u.subagent_type, state: { state: 'running' } } };
  if (u.sessionUpdate !== 'subagent_finished') return undefined;
  return { update: { ...child, state: { state: 'idle', stopReason: u.status === 'completed' ? 'end_turn' : u.status, ...(u.error && { problem: rpcError(u.error).message }) } } };
}

/** What Grok adds to a question that our hook made it ask. */
const FROM_HOOK = / — hook '[^']*\bantiphon-asks\b[^']*' asks: Antiphon$/;

/** It asks for a subagent in the name of the conversation, and says only here whose question it is. */
export const grokAsked = ({ title, _meta }: ToolInfo) => ({ from: _meta?.['x.ai/requestingSessionId'], title: title?.replace(FROM_HOOK, '') });

export function grokAnswer(method: string, params: unknown, ask: AskUser): Promise<unknown> | undefined {
  const p = (params ?? {}) as Asked;
  if (method === '_x.ai/ask_user_question') return askedQuestions(p, ask);
  if (method === '_x.ai/exit_plan_mode') return askedPlan(p, ask);
  return undefined;
}
