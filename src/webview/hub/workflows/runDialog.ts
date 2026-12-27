import { button, make } from '../../elements';
import type { Where } from '@antiphon/shared/runs/api';
import { field } from './parts';
import { PLACES_HINT, whereSelect } from './runs';

/** Asks what to work on, and where. Undefined if cancelled. */
export function askRequest(root: HTMLElement, name: string, places: { copy: boolean; last: Where }): Promise<{ request: string; where: Where } | undefined> {
  return new Promise((resolve) => {
    const dialog = make('dialog', 'runDialog');
    const text = make('textarea', '');
    text.rows = 5;
    text.placeholder = 'Describe the work, as you would in the chat';
    let where = places.last;
    let result: { request: string; where: Where } | undefined;
    const run = () => {
      if (!text.value.trim()) return text.focus();
      result = { request: text.value.trim(), where };
      dialog.close();
    };
    const actions = make('div', 'actions');
    actions.append(
      button('Start', '', run),
      button('Cancel', 'secondary', () => dialog.close()),
    );
    dialog.append(
      field(`What should /${name} work on?`, text),
      field(
        'Where',
        whereSelect('run.where', places, where, (w) => (where = w)),
        places.copy ? PLACES_HINT : undefined,
      ),
      actions,
    );
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
    root.append(dialog);
    dialog.showModal();
    text.focus();
  });
}
