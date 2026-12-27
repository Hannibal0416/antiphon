// The window is drawn again whenever something changes, so a button can be replaced while the user is on it.

const nameOf = (b: HTMLElement) => b.dataset.name ?? b.getAttribute('aria-label') ?? b.textContent ?? '';

/** The button that stands for this one now. */
export function nowOf(b: HTMLElement): HTMLElement | undefined {
  if (b.isConnected) return b;
  const name = nameOf(b);
  return [...document.querySelectorAll<HTMLElement>('button')].find((x) => nameOf(x) === name);
}

/** Draws a part again. The button that had the cursor has it afterwards, by its name, or else by its place. */
export function keepingFocus(before: HTMLElement, draw: () => HTMLElement): void {
  const buttons = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('button')];
  const old = buttons(before);
  const at = old.indexOf(document.activeElement as HTMLElement);
  const name = at < 0 ? '' : nameOf(old[at]);
  // Two chats can have the same title.
  const nth = old.slice(0, Math.max(0, at)).filter((b) => nameOf(b) === name).length;
  const now = buttons(draw());
  if (at < 0) return;
  (now.filter((b) => nameOf(b) === name)[nth] ?? now[at])?.focus();
}
