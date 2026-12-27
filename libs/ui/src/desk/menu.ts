import { button, make } from '../elements';
import { nowOf } from './again';

export interface Item {
  label: string;
  about?: string;
  picture?: SVGElement;
  /** The one that counts now. */
  chosen?: boolean;
  run(): void;
}

let open: { menu: HTMLElement; by: HTMLElement } | undefined;
/** Where the last menu was opened. A button can be gone when a second menu follows the first. */
let lastAt: DOMRect | undefined;

export function closeMenu(): void {
  open?.menu.remove();
  if (open) nowOf(open.by)?.setAttribute('aria-expanded', 'false');
  open = undefined;
}

/** A menu next to the button that was pressed. Pressing it again closes it. `null` is a line. */
export function openMenu(by: HTMLElement, title: string, items: (Item | null)[]): void {
  const again = !!open && nowOf(open.by) === by;
  closeMenu();
  if (again) return;
  const menu = make('div', 'menu');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', title);
  menu.append(make('div', 'menuTitle dim', title));
  for (const item of items) {
    if (!item) {
      menu.append(make('hr', ''));
      continue;
    }
    const b = button('', 'entry', () => {
      closeMenu();
      // The cursor is back where it was, unless the choice puts it elsewhere.
      nowOf(by)?.focus();
      item.run();
    });
    b.setAttribute('role', item.chosen === undefined ? 'menuitem' : 'menuitemradio');
    if (item.chosen !== undefined) b.setAttribute('aria-checked', String(item.chosen));
    if (item.picture) {
      b.classList.add('withPicture');
      b.append(item.picture);
    }
    b.append(make('strong', '', item.label));
    if (item.about) b.append(make('span', 'dim', item.about));
    menu.append(b);
  }
  document.body.append(menu);
  const at = nowOf(by)?.getBoundingClientRect() ?? lastAt ?? by.getBoundingClientRect();
  lastAt = at;
  menu.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  const below = at.bottom + 4;
  menu.style.top = `${below + menu.offsetHeight > window.innerHeight ? Math.max(8, at.top - menu.offsetHeight - 4) : below}px`;
  by.setAttribute('aria-expanded', 'true');
  open = { menu, by };
  const entries = [...menu.querySelectorAll<HTMLElement>('.entry')];
  entries[0]?.focus();
  menu.addEventListener('keydown', (e) => {
    const i = entries.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') entries[(i + 1) % entries.length]?.focus();
    else if (e.key === 'ArrowUp') entries[(i - 1 + entries.length) % entries.length]?.focus();
    else if (e.key === 'Escape') {
      closeMenu();
      nowOf(by)?.focus();
    } else return;
    e.preventDefault();
  });
}

window.addEventListener('mousedown', (e) => open && !open.menu.contains(e.target as Node) && !nowOf(open.by)?.contains(e.target as Node) && closeMenu());
// A click in a frame isn't heard here.
window.addEventListener('blur', closeMenu);
