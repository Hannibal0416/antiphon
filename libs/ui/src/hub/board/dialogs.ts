import { COLORS, type Color, type Project } from '@antiphon/shared/board/api';
import { button, make } from '../../elements';
import { call } from '../rpc';
import type { Column } from './columns';

/** Opens a dialog that is thrown away when it closes. */
function dialog(root: HTMLElement, title: string, ...content: HTMLElement[]): HTMLDialogElement {
  const el = make('dialog', 'box');
  const head = make('div', 'dialogHead');
  const close = button('×', 'icon', () => el.close());
  close.setAttribute('aria-label', 'Close');
  head.append(make('h2', '', title), close);
  el.setAttribute('aria-label', title);
  el.append(head, ...content);
  el.addEventListener('close', () => el.remove());
  root.append(el);
  el.showModal();
  return el;
}

export function field(name: string, control: HTMLElement): HTMLLabelElement {
  const el = make('label', 'field');
  el.append(make('span', '', name), control);
  return el;
}

export function select(options: { value: string; text: string }[], value: string): HTMLSelectElement {
  const el = make('select', '');
  for (const o of options) el.append(new Option(o.text, o.value));
  el.value = value;
  return el;
}

const COLOR_NAMES = Object.keys(COLORS) as Color[];
export const colorSelect = (value: Color) =>
  select(
    COLOR_NAMES.map((c) => ({ value: c, text: c[0] + c.slice(1).toLowerCase() })),
    value,
  );

/** Adds a column, or changes one of `columns`. */
export function columnDialog(root: HTMLElement, columns: Column[], column: Column | undefined, done: () => void): void {
  const old = column?.option;
  const name = make('input', '');
  name.name = 'columnName';
  name.required = true;
  name.value = old?.name ?? '';
  const description = make('input', '');
  description.name = 'columnDescription';
  description.value = old?.description ?? '';
  const color = colorSelect(old?.color ?? 'GRAY');
  const problem = make('p', 'dialogProblem');
  problem.setAttribute('role', 'alert');
  const save = make('button', '', old ? 'Save' : 'Add column');
  const buttons = make('div', 'actions');
  buttons.append(save);
  const form = make('form', '');
  form.append(field('Name', name), field('Description', description), field('Color', color), problem, buttons);

  const act = async (what: string, work: () => Promise<void>) => {
    try {
      await work();
      el.close();
      done();
    } catch (err) {
      problem.textContent = `${what}: ${(err as Error).message}`;
    }
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const values = { name: name.value, color: color.value as Color, description: description.value };
    void act('The column could not be saved', () => call('board.saveColumn', { id: old?.id, ...values }));
  });
  if (old) {
    const others = columns.filter((c) => c.option && c.option.id !== old.id);
    const at = columns.filter((c) => c.option).findIndex((c) => c.option!.id === old.id);
    const move = (text: string, by: 1 | -1, last: boolean) => {
      const b = button(text, 'secondary', () => void act('The column could not be moved', () => call('board.moveColumn', { id: old.id, by })));
      b.disabled = last;
      return b;
    };
    buttons.append(move('Move left', -1, at === 0), move('Move right', 1, at === others.length));
    if (others.length) {
      const count = column.cards.length;
      const to = select(
        others.map((c) => ({ value: c.option!.id, text: c.name })),
        others[0].option!.id,
      );
      to.name = 'cardsTo';
      const remove = button('Remove column', 'secondary', () => {
        const cardsTo = count ? to.value : undefined;
        void act('The column could not be removed', () => call('board.removeColumn', { id: old.id, cardsTo }));
      });
      const part = make('div', 'removeColumn');
      if (count) part.append(field(`If you remove it, move its ${count === 1 ? 'card' : `${count} cards`} to`, to));
      part.append(remove);
      form.append(part);
    }
  }
  const el = dialog(root, old ? 'Edit column' : 'New column', form);
  name.focus();
}

/** Lets the user choose one of their GitHub projects. This is the first time GitHub is asked anything. */
export function linkDialog(root: HTMLElement, linked: (project: Project) => void): void {
  const body = make('div', 'projects');
  const intro = make('p', 'hint', 'The project is shown as another board. Your own board stays as it is, and nothing is copied between them.');
  const el = dialog(root, 'Link a GitHub project', intro, body);
  void load();

  async function load(): Promise<void> {
    body.replaceChildren(make('p', 'dim', 'Asking GitHub for your projects…'));
    try {
      const { projects, suggested } = await call('board.projects');
      if (!projects.length) return body.replaceChildren(make('p', 'dim', 'There are no other projects that you can open.'));
      projects.sort((a, b) => Number(b.id === suggested) - Number(a.id === suggested));
      body.replaceChildren(...projects.map((p) => row(p, p.id === suggested)));
    } catch (err) {
      const problem = make('p', '', (err as Error).message);
      problem.setAttribute('role', 'alert');
      body.replaceChildren(
        problem,
        button('Try again', 'secondary', () => void load()),
      );
    }
  }

  function row(p: Project, suggested: boolean): HTMLElement {
    const b = button('', 'project', () => {
      el.close();
      linked(p);
    });
    b.append(make('strong', '', p.title), make('span', 'dim', `${p.owner} #${p.number}`));
    if (suggested) b.append(make('span', 'badge', "Used by this project's agents"));
    return b;
  }
}
