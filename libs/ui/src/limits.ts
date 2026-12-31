import type { PlanLimit } from '@antiphon/shared/types';
import { make } from './elements';
import { locale, tr } from './words';

/** Colour for how much is left, in percent. */
export const level = (left: number) => (left <= 10 ? 'critical' : left <= 25 ? 'low' : '');

/** Such as "Resets in 4d 21h 33m · Mon, Jan 4, 10:44 AM". */
export function resets(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const minutes = Math.ceil((d.getTime() - now) / 60_000);
  if (minutes <= 0) return tr('Should have reset by now');
  const [days, hours] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60)];
  const parts = [days && `${days}d`, hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`].filter(Boolean);
  const time = d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const today = d.toDateString() === new Date(now).toDateString();
  const at = today ? tr('today, {0}', time) : `${d.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
  return `${tr('Resets in {0}', parts.join(' '))} · ${at}`;
}

/** A bar for each limit of a plan, under the names of the models that share it. */
export function limitBars(limits: PlanLimit[]): HTMLElement[] {
  let group: string | undefined;
  return limits.flatMap((l) => {
    const title = l.group && l.group !== group ? [make('h4', 'limitGroup', l.group)] : [];
    group = l.group;
    const line = make('div', 'meterLine');
    line.append(make('span', '', l.label), make('span', 'dim', `${l.amount ? `${l.amount} · ` : ''}${tr('{0}% used', l.percentUsed)}`));
    const track = make('div', `meter ${level(100 - l.percentUsed)}`);
    const fill = make('div', '');
    fill.style.width = `${Math.min(100, Math.max(0, l.percentUsed))}%`;
    track.append(fill);
    return [...title, line, track, ...(l.resetsAt ? [make('div', 'resets', resets(l.resetsAt))] : [])];
  });
}
