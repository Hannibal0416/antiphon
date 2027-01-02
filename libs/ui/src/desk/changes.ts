import type { DeskChanges } from '@antiphon/shared/desk/messages';
import { button, make } from '../elements';
import { icon } from './icons';

const SIGN = { same: ' ', added: '+', gone: '−', gap: ' ' };

/** What an agent wants to change, or has changed, next to its chat. */
export function changesPane(c: DeskChanges, on: { close(): void; open(file: string): void; answer(yes: boolean): void }): HTMLElement {
  const pane = make('aside', 'changes');
  pane.setAttribute('aria-label', 'Changes');
  const head = make('header', '');
  const close = button('', 'tool', on.close);
  close.append(icon('close')!);
  close.title = 'Close';
  close.setAttribute('aria-label', 'Close the changes');
  head.append(make('h2', '', c.title), close);
  pane.append(head);
  if (c.proposal !== undefined) {
    const bar = make('div', 'bar answer');
    bar.append(
      button('Accept', '', () => on.answer(true)),
      button('Reject', 'secondary', () => on.answer(false)),
    );
    pane.append(bar);
  }
  const files = make('div', 'changedFiles');
  for (const f of c.files) {
    // One that isn't made yet can't be opened.
    const canOpen = !f.isGone && !(f.isNew && c.proposal !== undefined);
    files.append(fileOf(f, c.files.length <= 10, canOpen ? () => on.open(f.file) : undefined));
  }
  pane.append(files);
  return pane;
}

/** One file with its changes, which the user can fold. */
export function fileOf(f: DeskChanges['files'][number], isOpen: boolean, open?: () => void): HTMLDetailsElement {
  const part = make('details', 'file');
  part.open = isOpen;
  const line = make('summary', '');
  const count = (kind: 'added' | 'gone') => f.count?.[kind] ?? f.rows.filter((r) => r.kind === kind).length;
  line.append(make('strong', '', f.shown), make('span', 'plus', `+${count('added')}`), make('span', 'minus', `−${count('gone')}`));
  if (f.isNew || f.isGone) line.append(make('span', 'dim', f.isGone ? 'deleted' : 'new'));
  if (open)
    line.append(
      button('Open', 'link', (e) => {
        e.preventDefault();
        open();
      }),
    );
  const table = make('div', 'diff');
  table.tabIndex = 0;
  table.setAttribute('role', 'region');
  table.setAttribute('aria-label', `The change in ${f.shown}`);
  const inside = make('div', 'diffLines');
  for (const r of f.rows) {
    const row = make('div', r.kind);
    // The signs are read out, so that the colors aren't all there is.
    row.append(make('span', 'n', r.n === undefined ? '' : String(r.n)), make('span', 'sign', SIGN[r.kind]), make('span', 'code', r.kind === 'gap' ? r.text || '⋯' : r.text));
    inside.append(row);
  }
  table.append(f.rows.length ? inside : make('p', 'dim', 'It is the same as before.'));
  part.append(line, table);
  return part;
}
