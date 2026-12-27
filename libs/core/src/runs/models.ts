import type { AgentModel } from '@antiphon/shared/agents/common/abilities';

const squash = (text: string): string => text.toLowerCase().replace(/[\s\-_.·]+/g, '');

/**
 * The model that the user named in a messenger, such as "sonnet" or "Opus 4.7", among those of the run's agent.
 * A name that fits only part of one model counts when it fits no other, so "sonnet" finds "Sonnet 4.6".
 * The agent's own usual model has no name of its own, so it can't be named.
 */
export function matchModel(models: AgentModel[], word: string): AgentModel | undefined {
  const named = models.filter((m) => m.value);
  const w = squash(word);
  if (!w) return undefined;
  const exact = named.find((m) => squash(m.value) === w || squash(m.label) === w);
  if (exact) return exact;
  const some = named.filter((m) => squash(m.value).includes(w) || squash(m.label).includes(w));
  return some.length === 1 ? some[0] : undefined;
}

/**
 * The model in an answer such as "continue with sonnet" or "yes, go on with opus 4.7". Undefined if it names none.
 * Only these words, so that an answer that only mentions a model is not taken for a switch.
 */
export function continueWith(text: string): string | undefined {
  const m = /^\s*(?:(?:yes|ok|okay|sure)[\s,.!]+)?(?:please\s+)?(?:continue|go on|resume)(?:\s+(?:it|now))*\s+with\s+(?:the\s+)?(.+?)(?:\s+model)?\s*[.!]?\s*$/i.exec(text);
  return m?.[1];
}
