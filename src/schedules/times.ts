import { DAY_NAMES, type Schedule, type When } from './api';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** "08:30" as hours and minutes, or undefined if it is no time of day. */
export function timeOf(at: string): { h: number; m: number } | undefined {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(at.trim());
  return m ? { h: Number(m[1]), m: Number(m[2]) } : undefined;
}

/** Undefined if it can't run, such as "every 0 hours" or no weekday. */
export function checkWhen(w: When): string | undefined {
  if (w.kind === 'hours') return Number.isInteger(w.every) && w.every >= 1 && w.every <= 168 ? undefined : 'every 1 to 168 hours';
  if (!timeOf(w.at)) return 'a time such as 08:30';
  if (w.kind === 'weekdays' && (!w.days.length || w.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) return 'at least one day of the week';
  return undefined;
}

/**
 * The times it was due in the window (after, until], the latest last. In the Mac's own time zone, so "08:00" stays
 * 08:00 when the clocks change. Asked for long windows, it stops at about a year's worth.
 */
export function timesBetween(s: Pick<Schedule, 'when' | 'created'>, after: number, until: number): number[] {
  const w = s.when;
  if (checkWhen(w) || until <= after) return [];
  if (w.kind === 'hours') {
    const step = w.every * HOUR;
    const first = s.created + Math.max(1, Math.floor((after - s.created) / step) + 1) * step;
    const found: number[] = [];
    for (let t = first; t <= until && found.length < 400; t += step) if (t > after) found.push(t);
    return found;
  }
  const { h, m } = timeOf(w.at)!;
  const found: number[] = [];
  const day = new Date(after);
  day.setHours(0, 0, 0, 0);
  for (let i = 0; i < 400 && day.getTime() <= until; i++) {
    const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime();
    if (t > after && t <= until && (w.kind === 'daily' || w.days.includes(day.getDay()))) found.push(t);
    day.setDate(day.getDate() + 1);
  }
  return found;
}

/** The next time after now, or undefined if it never runs. */
export function nextTime(s: Pick<Schedule, 'when' | 'created'>, now: number): number | undefined {
  return timesBetween(s, now, now + 8 * DAY)[0];
}

/**
 * What the scheduler does now: the latest time that was due since it last ran, if it is within the grace period. An
 * older one was missed while the Mac slept or VS Code was closed, and is skipped, never run late; several missed times
 * run once.
 */
export function dueNow(s: Pick<Schedule, 'when' | 'created'>, last: number | undefined, now: number, graceMs: number): { run?: number; skipped?: number } {
  const since = last ?? s.created;
  const due = timesBetween(s, since, now).at(-1);
  if (due === undefined) return {};
  return now - due <= graceMs ? { run: due } : { skipped: due };
}

/** Such as "every day at 08:30", "on Monday, Friday at 09:00", "Monday to Friday at 09:00" or "every 4 hours". */
export function describe(w: When): string {
  if (w.kind === 'hours') return w.every === 1 ? 'every hour' : `every ${w.every} hours`;
  if (w.kind === 'daily') return `every day at ${w.at}`;
  const days = [...new Set(w.days)].sort((a, b) => a - b);
  if (days.length === 7) return `every day at ${w.at}`;
  if (days.join() === '1,2,3,4,5') return `Monday to Friday at ${w.at}`;
  return `on ${days.map((d) => DAY_NAMES[d]).join(', ')} at ${w.at}`;
}

/** One line, such as "asks workflow-admin every day at 08:00". */
export function summaryOf(s: Pick<Schedule, 'when' | 'what' | 'on' | 'toRemote'>): string {
  const what = s.what.kind === 'workflow' ? `starts /${s.what.workflow}` : `asks ${s.what.name}`;
  return `${what} ${describe(s.when)}${s.on ? '' : ', paused'}${s.toRemote ? ', posts to the remote chat' : ''}`;
}

/** The day of a time, in the Mac's time, as the daily cap counts. */
export const dayOf = (t: number): string => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
