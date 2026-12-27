const SVG = 'http://www.w3.org/2000/svg';

/** Like `make`, for parts of a picture. A page may not read styles out of attributes, so they are set in another way. */
export function draw<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>, text?: string): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'style') el.style.cssText = String(value);
    else el.setAttribute(name, String(value));
  }
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Text in a picture doesn't wrap. */
export const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s);

/** Makes a part of a picture work as a button, also with the keyboard. */
export function press(el: SVGElement, run: () => void): void {
  el.setAttribute('role', 'button');
  el.setAttribute('tabindex', '0');
  el.addEventListener('click', run);
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    run();
  });
}
