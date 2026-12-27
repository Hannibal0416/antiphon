import type { TabId, Topic } from '@antiphon/shared/hub/messages';
import { button, make } from '../elements';

/** One page of the hub. */
export interface Page {
  id: TabId;
  title: string;
  /** One or two sentences below the title. */
  about?: string;
  /** The main button, on the right of the title. */
  add?: { label: string; run(): void };
  /** What else the page can do, in front of that button. The list on the left is only for things to open. */
  actions?: { key: string; label: string; run(): void }[];
  /** Builds the page inside `root`; called once, when it is first shown. */
  open(root: HTMLElement): void;
  /** Shows one thing on it, after it was opened. Its data may not be there yet. */
  select?(key: string): void;
  /** It is shown again after another one was. */
  shown?(): void;
  /** Another one is shown now. */
  left?(): void;
  /** Something changed; called only after `open`. Never throw away what the user is typing. */
  changed?(topic: Topic): void;
}

let opener: (tab: TabId, key?: string) => void = () => {};
export const setOpener = (open: typeof opener): void => void (opener = open);
/** Shows another page, and one thing on it. */
export const goTo = (tab: TabId, key?: string): void => opener(tab, key);

const box = document.getElementById('problem')!;

/** Shows what went wrong above the page, until it is closed or something else works. */
export function showProblem(what: string, err: unknown): void {
  const text = `${what}: ${err instanceof Error ? err.message : String(err)}`;
  const close = button('×', 'icon', clearProblem);
  close.setAttribute('aria-label', 'Close');
  box.replaceChildren(make('span', '', text), close);
  box.hidden = false;
}

export function clearProblem(): void {
  box.hidden = true;
}

/** Runs something the user asked for, and shows the problem if it fails. */
export async function attempt<T>(what: string, work: () => Promise<T>): Promise<T | undefined> {
  try {
    const value = await work();
    clearProblem();
    return value;
  } catch (err) {
    showProblem(what, err);
    return undefined;
  }
}
