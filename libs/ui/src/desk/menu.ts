import { button, make } from '../elements';

export interface Item {
  label: string;
  about?: string;
  picture?: SVGElement;
  /** The one that counts now. */
  chosen?: boolean;
  run(): void;
}

let open: { menu: HTMLElement; by: HTMLElement } | undefined;

export function closeMenu(): void {
  open?.menu.remove();
  open?.by.setAttribute('aria-expanded', 'false');
  open = undefined;
}

/** A menu next to the button that was pressed. Pressing it again closes it. `null` is a line. */
export function openMenu(by: HTMLElement, title: string, items: (Item | null)[]): void {
  const again = open?.by === by;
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
  const at = by.getBoundingClientRect();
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
      by.focus();
    } else return;
    e.preventDefault();
  });
}

window.addEventListener('mousedown', (e) => open && !open.menu.contains(e.target as Node) && !open.by.contains(e.target as Node) && closeMenu());
// A click in a frame isn't heard here.
window.addEventListener('blur', closeMenu);
