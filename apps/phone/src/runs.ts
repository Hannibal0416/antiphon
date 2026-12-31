import type { PhoneProject, PhoneRun } from '@antiphon/shared/phone/messages';
import { mark } from '@antiphon/ui/desk/side';
import { make } from '@antiphon/ui/elements';

/** Where the phone keeps which headings the user folded or unfolded. */
const FOLDS = 'folds';

/** The headings over the runs of a project. Runs that are done are under neither. */
const PARTS = [
  { name: 'Running workflows', states: new Set(['queued', 'working', 'waiting']), isOpen: true },
  { name: 'Stopped workflows', states: new Set(['suspended', 'failed', 'aborted']), isOpen: false },
];

export const RUN: Record<string, string> = { queued: 'Waits in line', working: 'Works', waiting: 'Waits for you', suspended: 'Suspended', done: 'Finished', aborted: 'Given up', failed: 'Failed' };
/** Those can go on. */
export const CAN_RESUME = new Set(['suspended', 'failed', 'aborted']);

export const stepText = ({ steps, at }: PhoneRun): string => (steps && at !== undefined && at >= 0 ? `Step ${at + 1} of ${steps.length}: ${steps[at] ?? ''}` : '');

export function runParts({ folder, runs }: PhoneProject, row: (run: PhoneRun) => HTMLElement): HTMLElement[] {
  return PARTS.flatMap(({ name, states, isOpen }) => {
    const here = runs.filter((r) => states.has(r.state));
    if (!here.length) return [];
    const key = `${folder}\n${name}`;
    const part = make('details', 'runs');
    part.open = folds()[key] ?? isOpen;
    const head = make('summary', '', `${name} (${here.length})`);
    const hand = mark(here.some((r) => r.waits) ? 'you' : '');
    if (hand) head.append(hand);
    part.append(head, ...here.map(row));
    part.addEventListener('toggle', () => keep(key, part.open));
    return [part];
  });
}

function folds(): Record<string, boolean> {
  try {
    return (JSON.parse(localStorage.getItem(FOLDS) ?? 'null') as Record<string, boolean> | null) ?? {};
  } catch {
    return {};
  }
}

function keep(key: string, isOpen: boolean): void {
  try {
    localStorage.setItem(FOLDS, JSON.stringify({ ...folds(), [key]: isOpen }));
  } catch {}
}

/** The phone was taken off the Mac, so nothing of it stays. */
export function forgetFolds(): void {
  try {
    localStorage.removeItem(FOLDS);
  } catch {}
}
