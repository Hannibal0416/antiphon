/** Small helpers for building a page. Text is always set as text, never as HTML. */
export function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function button(text: string, cls: string, run: (e: MouseEvent) => void): HTMLButtonElement {
  const b = make('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', run);
  return b;
}
