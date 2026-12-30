import type { ReadyWorkflow } from '@antiphon/shared/workflows/api';
import { button, make } from '../../elements';

/** Small letters, and dashes as spaces, so that "fix bug" finds fix-bug. */
const plain = (text: string) => text.toLowerCase().replace(/[-_\s]+/g, ' ');

/** Those that have every word somewhere. One with the words in its name comes before one that only does something like it. */
export function searchReady(all: ReadyWorkflow[], text: string): ReadyWorkflow[] {
  const words = plain(text).trim().split(' ').filter(Boolean);
  if (!words.length) return all;
  const has = (where: string) => words.every((w) => plain(where).includes(w));
  const rank = (r: ReadyWorkflow) => (has(r.id) ? 0 : has(`${r.id} ${r.description}`) ? 1 : 2);
  return all.filter((r) => has(`${r.id} ${r.description} ${r.steps.join(' ')}`)).sort((a, b) => rank(a) - rank(b));
}

/**
 * Lets the user find a ready-made workflow in a long list. `added` says which ones they have. Gives back what was typed too, so that
 * it is still there when they come back from looking at one.
 */
export function chooseReady(root: HTMLElement, all: ReadyWorkflow[], added: (id: string) => boolean, text = ''): Promise<{ id?: string; text: string }> {
  return new Promise((resolve) => {
    const dialog = make('dialog', 'readyDialog');
    dialog.setAttribute('aria-labelledby', 'readyTitle');
    let id: string | undefined;

    const head = make('div', 'readyHead');
    const title = make('h2', '', 'Ready-made workflows');
    title.id = 'readyTitle';
    const close = button('×', 'icon', () => dialog.close());
    close.setAttribute('aria-label', 'Close');
    head.append(title, close);

    const search = make('input', '');
    search.type = 'search';
    search.value = text;
    search.placeholder = 'Search by name, what it does, or a step';
    search.dataset.key = 'ready.search';
    search.setAttribute('aria-label', 'Search ready-made workflows');
    const count = make('p', 'hint');
    count.setAttribute('role', 'status');
    const list = make('ul', 'readyList');

    const rows = () => [...list.querySelectorAll('button')];
    const row = (r: ReadyWorkflow) => {
      const b = button('', 'readyRow', () => {
        id = r.id;
        dialog.close();
      });
      b.dataset.key = `ready.${r.id}`;
      const name = make('span', 'readyName');
      name.append(make('strong', '', r.id), ...(added(r.id) ? [make('span', 'readyAdded', 'Added')] : []));
      b.append(name, make('span', '', r.description), make('span', 'dim', r.steps.join(' → ')));
      const li = make('li', '');
      li.append(b);
      return li;
    };
    const draw = () => {
      const found = searchReady(all, search.value);
      list.replaceChildren(...found.map(row));
      list.scrollTop = 0;
      count.textContent = !found.length ? 'Nothing found. Try another word.' : found.length === all.length ? `${all.length} workflows` : `${found.length} of ${all.length} workflows`;
    };
    search.addEventListener('input', draw);
    // From the search into the list and back, without the mouse.
    dialog.addEventListener('keydown', (e) => {
      const all = rows();
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Enter' && document.activeElement === search && !e.isComposing) {
        e.preventDefault();
        if (search.value.trim()) all[0]?.click();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const to = at + (e.key === 'ArrowDown' ? 1 : -1);
        if (to < 0) search.focus();
        else all[Math.min(to, all.length - 1)]?.focus();
      }
    });
    // A click beside it.
    dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve({ id, text: search.value });
    });
    const body = make('div', 'readyBody');
    body.append(head, search, count, list);
    dialog.append(body);
    draw();
    root.append(dialog);
    dialog.showModal();
    search.focus();
  });
}
