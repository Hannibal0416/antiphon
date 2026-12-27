import type { ModelTokens, UsageByModel } from './api';

const NONE: ModelTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const COUNTS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;

/** Both together. A cost counts only where it is known. */
export function plus(a: UsageByModel | undefined, b: UsageByModel): UsageByModel {
  const sum: UsageByModel = { ...a };
  for (const [model, u] of Object.entries(b)) {
    const was = sum[model] ?? NONE;
    const cost = was.cost === undefined && u.cost === undefined ? undefined : (was.cost ?? 0) + (u.cost ?? 0);
    sum[model] = { ...(Object.fromEntries(COUNTS.map((k) => [k, was[k] + u[k]])) as Omit<ModelTokens, 'cost'>), ...(cost !== undefined && { cost }) };
  }
  return sum;
}

/**
 * What was used between two totals of one conversation. A model whose total is lower than before started from nothing
 * again, as after /clear, so all of its total is new.
 */
export function since(now: UsageByModel, before: UsageByModel): UsageByModel {
  const used: UsageByModel = {};
  for (const [model, u] of Object.entries(now)) {
    const was = before[model];
    const again = !was || COUNTS.some((k) => u[k] < was[k]) || (u.cost ?? 0) < (was.cost ?? 0);
    const part: ModelTokens = again
      ? u
      : {
          ...(Object.fromEntries(COUNTS.map((k) => [k, u[k] - was[k]])) as Omit<ModelTokens, 'cost'>),
          ...(u.cost !== undefined && { cost: u.cost - (was.cost ?? 0) }),
        };
    if (COUNTS.some((k) => part[k] > 0) || (part.cost ?? 0) > 0) used[model] = part;
  }
  return used;
}

/** All models together; the cost is missing if no model has one. */
export function total(usage: UsageByModel): ModelTokens {
  return Object.values(usage).reduce((sum, u) => plus({ all: sum }, { all: u }).all, NONE);
}

/** How much of the input was read from the prompt cache, from 0 to 1; undefined without input. */
export function cacheShare(u: ModelTokens): number | undefined {
  const input = u.input + u.cacheRead + u.cacheWrite;
  return input ? u.cacheRead / input : undefined;
}
