import type { PlanLimit } from '@antiphon/shared/types';
import { percent, resetTime, windowName } from '../common/limits';

interface Usage {
  command?: { data?: { groups?: { name: string; buckets?: { name: string; window?: string; remaining_fraction?: number; reset_time?: string }[] }[] } };
}

/** Reads what `agy usage --output-format json` prints, as version 1.6.4 does it. Its models share limits in groups. */
export function antigravityLimits(output: string): PlanLimit[] {
  let groups: NonNullable<NonNullable<Usage['command']>['data']>['groups'];
  try {
    groups = (JSON.parse(output) as Usage).command?.data?.groups;
  } catch {
    // Said below.
  }
  if (!Array.isArray(groups)) throw new Error("this version of the Antigravity CLI doesn't tell its limits. Update it");
  return groups.flatMap((g) =>
    (g.buckets ?? []).flatMap((b) =>
      typeof b.remaining_fraction === 'number'
        ? [{ group: g.name, label: windowName(b.window, b.name.replace(/ remaining$/i, '')), percentUsed: percent((1 - b.remaining_fraction) * 100), ...resetTime(b.reset_time) }]
        : [],
    ),
  );
}
