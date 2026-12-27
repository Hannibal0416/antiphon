// The window is drawn again whenever something changes, so a button can be replaced while the user is on it.
// `data-name` says which one it is, where its text can change or another button can have the same.

const nameOf = (b: HTMLElement) => b.dataset.name ?? b.getAttribute('aria-label') ?? b.textContent ?? '';
const buttonsOf = (el: ParentNode) => [...el.querySelectorAll<HTMLElement>('button')];

/** Says which button it is, and gives it back. */
export function named<B extends HTMLElement>(b: B, name: string): B {
  b.dataset.name = name;
  return b;
}

/** The button that stands for this one now. */
export function nowOf(b: HTMLElement): HTMLElement | undefined {
  return b.isConnected ? b : buttonsOf(document).find((x) => nameOf(x) === nameOf(b));
}

/** Draws a part again. The button that had the cursor has it afterwards. If it is gone from a list, the line that is there now has it. */
export function keepingFocus(before: HTMLElement, draw: () => HTMLElement): void {
  const old = buttonsOf(before);
  const at = old.indexOf(document.activeElement as HTMLElement);
  const after = draw();
  if (at < 0 || old[at].isConnected) return;
  const now = buttonsOf(after);
  const same = now.find((b) => nameOf(b) === nameOf(old[at]));
  // Only a line that goes somewhere: never another button that stops or closes something.
  const isLine = (b: HTMLElement) => b.classList.contains('row');
  // The button that closes a chat stands after its line.
  const from = isLine(old[at]) ? at : old[at].closest('.chat') ? at - 1 : undefined;
  const line = from === undefined ? undefined : (now.slice(from).find(isLine) ?? now.filter(isLine).at(-1));
  (same ?? line)?.focus();
}
