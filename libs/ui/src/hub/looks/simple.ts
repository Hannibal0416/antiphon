import { button, make } from '../../elements';
import { COLUMNS, type Graph } from '../home/graph';
import { keepFocus } from '../split';
import type { Look } from './look';

/** Lists instead of a picture. */
export const simple: Look = {
  id: 'simple',
  title: 'Simple',
  about: 'Plain lists, no picture',
  picture: '<path d="M16 16h88M16 32h88M16 48h88" stroke="#fff" stroke-width="6"/>',
  show(host, first, open) {
    const el = make('div', 'homeLists');
    host.append(el);
    const update = (graph: Graph) =>
      keepFocus(el, () =>
        el.replaceChildren(
          ...COLUMNS.map((title, column) => {
            const list = make('section', '');
            list.append(make('h2', '', title));
            for (const n of graph.nodes.filter((x) => x.column === column)) {
              const b = button('', `entry ${n.state}`, () => open(n));
              b.dataset.key = n.id;
              b.append(make('strong', '', n.name), make('span', 'dim', n.about));
              list.append(b);
            }
            return list;
          }),
        ),
      );
    update(first);
    return { update, close: () => el.remove() };
  },
};
