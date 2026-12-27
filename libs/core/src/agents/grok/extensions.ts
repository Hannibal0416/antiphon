import type { AskUser, News } from '../acp/acpSession';
import { rpcError } from '../acp/connection';
import type { ToolInfo } from '../acp/protocol';
import type { Question } from '@antiphon/shared/agents/common/asks';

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

interface Asked {
  questions?: { question: string; options?: { label: string; description?: string }[]; multiSelect?: boolean | null }[];
  planContent?: string | null;
}

export function grokAnswer(method: string, params: unknown, ask: AskUser): Promise<unknown> | undefined {
  const p = (params ?? {}) as Asked;
  if (method === '_x.ai/ask_user_question') return questions(p, ask);
  if (method === '_x.ai/exit_plan_mode') return plan(p, ask);
  return undefined;
}

async function questions(p: Asked, ask: AskUser): Promise<unknown> {
  const all = (p.questions ?? []).map((q): Question => ({
    question: q.question,
    header: '',
    options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description ?? '' })),
    multiSelect: !!q.multiSelect,
  }));
  const answers = all.length ? await ask.questions(all) : undefined;
  if (!answers) return { outcome: 'cancelled' };
  const given = all.flatMap((q): [string, unknown][] => {
    const answer = answers[q.question];
    if (answer === undefined) return [];
    // Several choices come here as one text.
    return [[q.question, q.multiSelect && !q.options.some((o) => o.label === answer) ? answer.split(', ') : answer]];
  });
  return { outcome: 'accepted', answers: Object.fromEntries(given) };
}

/** It doesn't write its plan into the chat, so the user sees it with the question. */
async function plan(p: Asked, ask: AskUser): Promise<unknown> {
  const text = p.planContent?.trim() ?? '';
  const { answer } = await ask.permission({ tool: 'ExitPlanMode', input: { plan: text }, action: 'start working on this plan', detail: text });
  return { outcome: answer === 'no' ? 'cancelled' : 'approved' };
}
