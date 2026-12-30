import type { PlanLimit } from '@antiphon/shared/types';
import { briefly } from '../acp/briefly';
import type { Command } from '../acp/connection';
import { percent, resetTime } from '../common/limits';

interface Quota {
  isUnlimitedEntitlement?: boolean;
  entitlementRequests?: number;
  usedRequests?: number;
  remainingPercentage?: number;
  resetDate?: string;
  hasQuota?: boolean;
  /** Counted in AI credits. Otherwise in premium requests, as in older plans. */
  tokenBasedBilling?: boolean;
}

const NAMES: Record<string, string> = { chat: 'Chat', completions: 'Completions', session: 'Session', weekly: 'Week' };

/** Asks Copilot in the way of its own SDK, as for a copy of a conversation (`copy.ts`). Nothing is sent to a model. */
export function copilotLimits(command: Command, cwd: string): Promise<PlanLimit[]> {
  return briefly({ ...command, args: ['--headless', '--no-auto-update', '--stdio'], framed: true }, cwd, async (c) => {
    await c.request('connect', {});
    const { quotaSnapshots } = await c.request<{ quotaSnapshots?: Record<string, Quota | undefined> }>('account.getQuota', {});
    return Object.entries(quotaSnapshots ?? {}).flatMap(([key, q]) => {
      if (!q || q.isUnlimitedEntitlement || q.hasQuota === false || typeof q.remainingPercentage !== 'number') return [];
      const label = key === 'premium_interactions' ? (q.tokenBasedBilling ? 'AI credits' : 'Premium requests') : (NAMES[key] ?? key.replaceAll('_', ' '));
      const amount = q.entitlementRequests && q.entitlementRequests > 0 && q.usedRequests !== undefined ? { amount: `${Math.round(q.usedRequests)} of ${q.entitlementRequests}` } : {};
      return [{ label, percentUsed: percent(100 - q.remainingPercentage), ...amount, ...resetTime(q.resetDate) }];
    });
  });
}
