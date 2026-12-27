import { make } from '../../elements';

export interface DragTarget {
  start(): void;
  end(): void;
  /** `after` is the card above the drop line; null at the top. */
  drop(card: string, column: HTMLElement, after: string | null): void;
}

/** Lets cards be dragged between and inside the columns in `area`. */
export function dragCards(area: HTMLElement, target: DragTarget): void {
  let dragged: HTMLElement | undefined;
  const line = make('div', 'dropLine');

  const finish = () => {
    dragged?.classList.remove('dragged');
    dragged = undefined;
    line.remove();
  };
  area.addEventListener('dragstart', (e) => {
    dragged = (e.target as HTMLElement).closest<HTMLElement>('.card') ?? undefined;
    if (!dragged) return;
    e.dataTransfer?.setData('text/plain', '');
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    dragged.classList.add('dragged');
    target.start();
  });
  area.addEventListener('dragover', (e) => {
    const column = (e.target as HTMLElement).closest<HTMLElement>('.column');
    if (!dragged || !column) return;
    e.preventDefault(); // allows the drop
    const list = column.querySelector<HTMLElement>('.cards')!;
    const below = [...list.querySelectorAll<HTMLElement>('.card')].find((c) => {
      const { top, height } = c.getBoundingClientRect();
      return c !== dragged && e.clientY < top + height / 2;
    });
    if (line.parentElement !== list || line.nextElementSibling !== (below ?? null)) list.insertBefore(line, below ?? null);
  });
  area.addEventListener('dragleave', (e) => {
    if (!area.contains(e.relatedTarget as Node | null)) line.remove();
  });
  area.addEventListener('drop', (e) => {
    const column = line.closest<HTMLElement>('.column');
    if (!dragged || !column) return;
    e.preventDefault();
    let above = line.previousElementSibling as HTMLElement | null;
    if (above === dragged) above = above.previousElementSibling as HTMLElement | null;
    const card = dragged.dataset.card!;
    finish();
    target.end();
    target.drop(card, column, above?.dataset.card ?? null);
  });
  area.addEventListener('dragend', () => {
    if (!dragged) return; // it was dropped
    finish();
    target.end();
  });
}
