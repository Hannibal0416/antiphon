import type { Board, Card, Option, SelectField } from '@antiphon/shared/board/api';
import { reorder } from '@antiphon/shared/board/order';

export interface Column {
  /** Missing for the cards without a choice. */
  option?: Option;
  name: string;
  cards: Card[];
}

export interface Move {
  field: string;
  /** Missing to clear the field. */
  option?: string;
  /** The card above, null for the top. Left out, the place stays. */
  after?: string | null;
}

export const optionOf = (card: Card, field: string): string | undefined => card.values.find((v) => v.field === field)?.option;

/** One column per choice, in the field's order. A choice that no longer exists counts as none. */
export function columnsOf(board: Board, cards = board.cards): Column[] {
  const field = board.fields.find((f) => f.id === board.columnsBy);
  if (!field) return [{ name: 'All cards', cards }];
  const columns = field.options.map((option): Column => ({ option, name: option.name, cards: [] }));
  const none: Column = { name: `No ${field.name}`, cards: [] };
  const byId = new Map(columns.map((c) => [c.option!.id, c]));
  for (const card of cards) (byId.get(optionOf(card, field.id) ?? '') ?? none).cards.push(card);
  // Cards of the local board always have a column, unless someone's edit of the file left one out.
  const show = none.cards.length || !(board.can.edit && field.id === 'status');
  return show ? [none, ...columns] : columns;
}

/** Whether a card would end up where it already is. */
export function staysPut(columns: Column[], card: Card, option: string | undefined, after: string | null): boolean {
  const column = columns.find((c) => c.cards.includes(card));
  if (!column || column.option?.id !== option) return false;
  const above = column.cards[column.cards.indexOf(card) - 1]?.id ?? null;
  return after === above || after === card.id;
}

/** The cards after a move. The moved card is a copy, the others are the same objects. */
export function moved(cards: Card[], id: string, field: SelectField, move: Move): Card[] {
  const old = cards.find((c) => c.id === id);
  if (!old) return cards;
  const chosen = field.options.find((o) => o.id === move.option);
  const values = old.values.filter((v) => v.field !== field.id);
  if (chosen) values.push({ field: field.id, name: field.name, text: chosen.name, option: chosen.id });
  const card = { ...old, values };
  const all = cards.map((c) => (c === old ? card : c));
  if (move.after === undefined) return all;
  const above = move.after === null ? null : all.find((c) => c.id === move.after);
  return reorder(all, card, above, (c) => optionOf(c, field.id) === move.option);
}

/** Puts one card back as it was in `before`, and leaves everything that changed since. */
export function putBack(cards: Card[], before: Card[], id: string): Card[] {
  const at = before.findIndex((c) => c.id === id);
  if (at < 0) return cards;
  const rest = cards.filter((c) => c.id !== id);
  const above = before
    .slice(0, at)
    .reverse()
    .find((b) => rest.some((c) => c.id === b.id));
  rest.splice(above ? rest.findIndex((c) => c.id === above.id) + 1 : 0, 0, before[at]);
  return rest;
}
