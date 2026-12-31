/** What a tool writes to say where each part of a script comes from: a "source map". */
export interface SourceMapFile {
  sources?: unknown;
  sourcesContent?: unknown;
  sourceRoot?: unknown;
  mappings?: unknown;
  /** Several of them, one after the other. */
  sections?: unknown;
}

const DIGITS = new Map('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').map((c, i) => [c.charCodeAt(0), i]));
const [COMMA, SEMICOLON] = [44, 59];

export interface Spot {
  line: number;
  column: number;
}
export interface Original extends Spot {
  source: string;
  /** What was in that file, if the tool wrote it down. */
  content?: string;
}

/**
 * Where these places of the script come from. All of them count from 0. Node can do this too, but it reads all of the map
 * into memory first, which stops the app for a while with those of large scripts. This goes through it only once.
 */
export function originals(map: SourceMapFile, spots: Spot[]): (Original | undefined)[] {
  const found: (Original | undefined)[] = spots.map(() => undefined);
  if (Array.isArray(map?.sections)) {
    const sections = map.sections.filter((s) => s?.map && !Array.isArray(s.map.sections) && Number.isInteger(s.offset?.line) && Number.isInteger(s.offset?.column));
    const own = spots.map(({ line, column }) => sections.filter(({ offset }) => offset.line < line || (offset.line === line && offset.column <= column)).at(-1));
    for (const section of new Set(own)) {
      if (!section) continue;
      const { offset } = section;
      const mine = spots.map((_, n) => n).filter((n) => own[n] === section);
      const those = originals(
        section.map,
        mine.map((n) => ({ line: spots[n].line - offset.line, column: spots[n].line === offset.line ? spots[n].column - offset.column : spots[n].column })),
      );
      mine.forEach((n, k) => (found[n] = those[k]));
    }
    return found;
  }
  const { mappings, sources, sourcesContent, sourceRoot } = map ?? {};
  if (typeof mappings !== 'string' || !Array.isArray(sources)) return found;
  const last = Math.max(...spots.map((s) => s.line));
  const inLine = new Map<number, (Spot & { n: number })[]>();
  spots.forEach((spot, n) => inLine.set(spot.line, [...(inLine.get(spot.line) ?? []), { ...spot, n }]));
  const at: (({ source: number } & Spot) | undefined)[] = [];
  let wanted = inLine.get(0);
  let [line, column, source, fromLine, fromColumn] = [0, 0, 0, 0, 0];
  for (let i = 0; i < mappings.length && line <= last;) {
    const c = mappings.charCodeAt(i);
    if (c === SEMICOLON) {
      wanted = inLine.get(++line);
      column = 0;
      i++;
      continue;
    }
    if (c === COMMA) {
      i++;
      continue;
    }
    // Up to five numbers, each as the difference to the one before.
    const numbers: number[] = [];
    for (let isPart = true; isPart && i < mappings.length;) {
      let [value, shift, digit] = [0, 0, 32];
      while (digit & 32 && i < mappings.length) {
        digit = DIGITS.get(mappings.charCodeAt(i++)) ?? 0;
        value += (digit & 31) << shift;
        shift += 5;
      }
      numbers.push(value & 1 ? -(value >>> 1) : value >>> 1);
      const next = mappings.charCodeAt(i);
      isPart = next !== COMMA && next !== SEMICOLON;
    }
    column += numbers[0];
    const isKnown = numbers.length >= 4;
    if (isKnown) {
      source += numbers[1];
      fromLine += numbers[2];
      fromColumn += numbers[3];
    }
    for (const spot of wanted ?? []) {
      if (column > spot.column) continue;
      at[spot.n] = isKnown ? { source, line: fromLine, column: fromColumn } : undefined;
    }
  }
  return spots.map((_, n) => {
    const from = at[n];
    const name: unknown = from && sources[from.source];
    if (!from || typeof name !== 'string') return undefined;
    const isWhole = /^(?:\w[\w+.-]*:|\/)/.test(name);
    const root = typeof sourceRoot === 'string' && sourceRoot && !isWhole ? sourceRoot.replace(/\/?$/, '/') : '';
    const content: unknown = Array.isArray(sourcesContent) ? sourcesContent[from.source] : undefined;
    return { source: root + name, line: from.line, column: from.column, ...(typeof content === 'string' && { content }) };
  });
}
