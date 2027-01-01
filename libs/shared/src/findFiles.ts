/** As the Finder does it: a9 before a10, and upper case next to lower case. */
export const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Those whose path has all of these words. First the ones that have them in their own name, then the shorter paths. */
export function findFiles(paths: string[], text: string, most: number): { found: string[]; more: boolean } {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (where: string) => words.every((w) => where.includes(w));
  const hits = paths.flatMap((name) => {
    const path = name.toLowerCase();
    if (!has(path)) return [];
    return [{ name, rank: (has(path.slice(path.lastIndexOf('/') + 1)) ? 0 : 10_000) + name.length }];
  });
  hits.sort((a, b) => a.rank - b.rank || byName.compare(a.name, b.name));
  return { found: hits.slice(0, most).map((h) => h.name), more: hits.length > most };
}
