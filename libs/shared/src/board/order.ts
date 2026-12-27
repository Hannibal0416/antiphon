/**
 * Moves an item behind `after`, or before the first of its column (`inColumn`) if that is null.
 * If `after` is gone, it goes to the end.
 */
export function reorder<T>(items: T[], item: T, after: T | null | undefined, inColumn: (other: T) => boolean): T[] {
  const rest = items.filter((x) => x !== item);
  const first = after === null ? rest.findIndex(inColumn) : after === undefined ? -1 : rest.indexOf(after) + 1 || -1;
  rest.splice(first < 0 ? rest.length : first, 0, item);
  return rest;
}
