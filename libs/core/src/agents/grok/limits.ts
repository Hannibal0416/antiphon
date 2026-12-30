import type { PlanLimit } from '@antiphon/shared/types';
import { greet, type Profile } from '../acp/acpSession';
import { briefly } from '../acp/briefly';
import { percent, resetTime } from '../common/limits';

interface Cents {
  /** Missing for 0. */
  val?: number;
}
interface Billing {
  config?: {
    creditUsagePercent?: number;
    currentPeriod?: { type?: string; end?: string };
    monthlyLimit?: Cents;
    used?: Cents;
    billingPeriodEnd?: string;
  };
}

/** Grok has a request of its own for this, which needs no conversation. Older accounts only have an amount for each month. */
export function grokLimits(profile: Profile, cwd: string): Promise<PlanLimit[]> {
  return briefly(profile.command, cwd, async (c) => {
    await greet(c, profile);
    const said = await c.request<Billing & { result?: Billing }>('_x.ai/billing', {});
    const { config } = said.result ?? said;
    if (!config) return [];
    const { creditUsagePercent, currentPeriod, monthlyLimit, used } = config;
    const usage = creditUsagePercent ?? (monthlyLimit?.val ? ((used?.val ?? 0) / monthlyLimit.val) * 100 : undefined);
    if (usage === undefined) return [];
    const type = currentPeriod?.type ?? '';
    const label = type.endsWith('WEEKLY') ? 'Week' : type.endsWith('MONTHLY') || !currentPeriod ? 'Month' : 'Usage';
    return [{ label, percentUsed: percent(usage), ...resetTime(currentPeriod?.end ?? config.billingPeriodEnd) }];
  });
}
