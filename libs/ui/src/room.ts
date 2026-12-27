/**
 * Says when an element has another size, and when the user sees it again. A page that was hidden often isn't told about its
 * size: it is the same as before, though it was nothing in between. Gives back what ends it.
 */
export function watchRoom(el: Element, sized: () => void, seen: () => void = sized): () => void {
  // A simulated page has neither.
  if (typeof ResizeObserver === 'undefined' || typeof IntersectionObserver === 'undefined') return () => {};
  const watching = [new ResizeObserver(sized), new IntersectionObserver((all) => all[all.length - 1].isIntersecting && seen())];
  for (const w of watching) w.observe(el);
  return () => {
    for (const w of watching) w.disconnect();
  };
}
