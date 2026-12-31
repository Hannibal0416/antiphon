import { make } from '../elements';

const LEAST = 320;
/** So much is left for the chat. */
const FOR_CHAT = 300;
const STEP = 40;

/** On the left of `pane`, to make it wider or narrower: with the pointer, or with the arrow keys. A double click undoes it. */
export function edgeOf(pane: HTMLElement): HTMLElement {
  const edge = make('div', 'besideEdge');
  edge.tabIndex = 0;
  edge.setAttribute('role', 'separator');
  edge.setAttribute('aria-orientation', 'vertical');
  edge.setAttribute('aria-label', 'Width of what is next to the chat');
  edge.title = 'Pull to make it wider. A double click sets it back.';
  const most = () => Math.max(LEAST, (pane.parentElement?.clientWidth ?? 0) - FOR_CHAT);
  const say = (now: number) => {
    for (const [name, n] of Object.entries({ now, min: LEAST, max: most() })) edge.setAttribute(`aria-value${name}`, String(n));
  };
  const set = (width: number) => {
    const now = Math.round(Math.min(Math.max(width, LEAST), most()));
    pane.style.setProperty('--width', `${now}px`);
    say(now);
  };
  say(LEAST);
  edge.addEventListener('focus', () => say(pane.offsetWidth));
  edge.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    // Else the chat's frame would take the pointer.
    edge.setPointerCapture(e.pointerId);
    const from = e.clientX + pane.offsetWidth;
    const move = (m: PointerEvent) => set(from - m.clientX);
    edge.addEventListener('pointermove', move);
    edge.addEventListener('lostpointercapture', () => edge.removeEventListener('pointermove', move), { once: true });
  });
  edge.addEventListener('dblclick', () => pane.style.removeProperty('--width'));
  edge.addEventListener('keydown', (e) => {
    const by = e.key === 'ArrowLeft' ? STEP : e.key === 'ArrowRight' ? -STEP : 0;
    if (!by) return;
    e.preventDefault();
    set(pane.offsetWidth + by);
  });
  return edge;
}
