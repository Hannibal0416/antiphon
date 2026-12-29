import type { BlockKind } from '@antiphon/shared/workflows/api';

/** Drag and drop in the builder: what is being dragged, and where it can go. `step` is also the id of a condition or loop, which moves with all that is in it. */
export type Dragged = { kind: 'agent'; agent: string } | { kind: 'approval' } | { kind: 'block'; block: BlockKind } | { kind: 'member'; step: string; index: number } | { kind: 'step'; step: string };

interface Zone {
  accepts(d: Dragged): boolean;
  drop(d: Dragged): void;
}

const zones = new WeakMap<Element, Zone>();
let dragged: Dragged | undefined;
let over: HTMLElement | undefined;

/** `picture` is what moves with the mouse, if it is more than the element itself. */
export function draggable(el: HTMLElement, what: Dragged, picture = el): void {
  el.draggable = true;
  el.addEventListener('dragstart', (e) => {
    e.stopPropagation();
    finish();
    dragged = what;
    // No text/plain: a text field would take it as something to insert.
    e.dataTransfer?.setData('application/x-antiphon', what.kind);
    e.dataTransfer?.setDragImage(picture, 12, 12);
    // Chrome gives up the drag if the page changes right now.
    setTimeout(() => {
      if (dragged !== what) return;
      for (const z of document.querySelectorAll('[data-drop]')) z.classList.toggle('canDrop', zones.get(z)?.accepts(what) ?? false);
    });
  });
  el.addEventListener('dragend', finish);
}

/** `label` is shown in the place while something that fits is dragged. */
export function dropZone(el: HTMLElement, label: string, zone: Zone): void {
  zones.set(el, zone);
  el.dataset.drop = label;
  const allow = (e: DragEvent) => {
    // What doesn't fit here may fit in the place around it.
    if (!dragged || !zone.accepts(dragged)) return;
    e.preventDefault();
    e.stopPropagation();
    if (over === el) return;
    over?.classList.remove('dropHere');
    over = el;
    el.classList.add('dropHere');
  };
  el.addEventListener('dragenter', allow);
  el.addEventListener('dragover', allow);
  el.addEventListener('dragleave', (e) => {
    if (over !== el || el.contains(e.relatedTarget as Node | null)) return;
    el.classList.remove('dropHere');
    over = undefined;
  });
  el.addEventListener('drop', (e) => {
    if (!dragged || !zone.accepts(dragged)) return;
    e.preventDefault();
    e.stopPropagation();
    const what = dragged;
    finish(); // dropping draws the builder again, and then "dragend" never comes
    zone.drop(what);
  });
}

function finish(): void {
  dragged = undefined;
  over = undefined;
  for (const el of document.querySelectorAll('.canDrop, .dropHere')) el.classList.remove('canDrop', 'dropHere');
}
