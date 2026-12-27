import { make } from '../elements';

/** What the user opened or closed, so that it stays that way when a list is drawn again. */
const chosen = new Map<string, boolean>();

/** A group that can be folded. `key` identifies it; `always` keeps it open while searching. */
export function fold(o: { key: string; title: string; count: string; open: boolean; always?: boolean; cls?: string }, ...content: HTMLElement[]): HTMLElement {
  const el = make('details', `fold ${o.cls ?? ''}`.trim());
  el.open = o.always || (chosen.get(o.key) ?? o.open);
  const head = make('summary', '');
  head.dataset.key = o.key;
  head.append(make('h3', '', o.title), make('span', 'dim', o.count));
  // The click comes before the change.
  head.addEventListener('click', () => {
    if (!o.always) chosen.set(o.key, !el.open);
  });
  el.append(head, ...content);
  return el;
}

/** Draws a list again and puts the keyboard focus back. Moving an element takes the cursor out of it. */
export function redraw(list: HTMLElement, content: HTMLElement[]): void {
  const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement) : undefined;
  list.replaceChildren(...content);
  if (!focused) return;
  if (list.contains(focused)) return focused.focus();
  const { key } = focused.dataset;
  if (key) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

export const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
