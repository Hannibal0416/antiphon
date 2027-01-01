import type { Question } from '@antiphon/shared/agents/common/asks';
import type { AskUser } from './acpSession';

/** Questions and a plan for the user, from agents that ask about them in a way of their own. */
export interface Asked {
  questions?: { question: string; options?: { label: string; description?: string }[]; multiSelect?: boolean | null }[];
  planContent?: string | null;
}

export async function askedQuestions(p: Asked, ask: AskUser): Promise<unknown> {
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

/** It isn't written into the chat, so the user sees it with the question. */
export async function askedPlan(p: Asked, ask: AskUser): Promise<unknown> {
  const text = p.planContent?.trim() ?? '';
  const { answer } = await ask.permission({ tool: 'ExitPlanMode', input: { plan: text }, action: 'start working on this plan', detail: text });
  return { outcome: answer === 'no' ? 'cancelled' : 'approved' };
}
