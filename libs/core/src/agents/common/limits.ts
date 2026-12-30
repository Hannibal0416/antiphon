import type { PlanLimit } from '@antiphon/shared/types';

/** The agents name the same windows in their own ways, so they are named here, as for Claude. */
const WINDOWS: Record<string, string> = { '5h': 'Session (5 hours)', PT5H: 'Session (5 hours)', weekly: 'Week', P7D: 'Week', P1M: 'Month' };

/** `label`: the agent's own name for it, for a window that is not known here. */
export const windowName = (window: string | undefined, label?: string): string => (window && WINDOWS[window]) || label || window || 'Usage';

/** Rounded, but only a limit that is reached says 100%, and only one that is untouched 0%. */
export function percent(used: number): number {
  if (used > 0 && used < 1) return 1;
  if (used > 99 && used < 100) return 99;
  return Math.min(100, Math.max(0, Math.round(used)));
}

/** An answer with a time that can't be read is still worth showing. */
export const resetTime = (at: unknown): Pick<PlanLimit, 'resetsAt'> => (typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? { resetsAt: at } : {});
