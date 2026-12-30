import type { PlanLimit } from '@antiphon/shared/types';
import { greet, type Profile } from '../acp/acpSession';
import { briefly } from '../acp/briefly';
import { percent, resetTime, windowName } from '../common/limits';

interface Quota {
  pools: { label?: string; meters: { label?: string; window?: string; usedPercent?: number; used?: number; limit?: number; unit?: string; resetsAt?: string }[] }[];
}

/** Codex tells them with a request of the protocol that needs no conversation, as of version 2.14 of its adapter. A balance of credits is no limit. */
export function codexLimits(profile: Profile, cwd: string): Promise<PlanLimit[]> {
  return briefly(profile.command, cwd, async (c) => {
    const { agentCapabilities: can } = await greet<{ agentCapabilities?: { quota?: object } }>(c, profile);
    if (!can?.quota) throw new Error("this version of the Codex adapter doesn't tell its limits. Update it");
    const { pools } = await c.request<Quota>('quota/status', {});
    return pools.flatMap((p) =>
      p.meters.flatMap((m) => {
        const used = m.usedPercent ?? (m.used !== undefined && m.limit ? (m.used / m.limit) * 100 : undefined);
        if (used === undefined) return [];
        const amount = m.used !== undefined && m.limit !== undefined ? { amount: `${m.used} of ${m.limit}${m.unit ? ` ${m.unit}` : ''}` } : {};
        // A cap of a month is about money, so it keeps its own name.
        const label = m.unit && m.label ? m.label : windowName(m.window, m.label);
        return [{ ...(p.label && { group: p.label }), label, percentUsed: percent(used), ...amount, ...resetTime(m.resetsAt) }];
      }),
    );
  });
}
