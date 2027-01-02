import type { DeskChanges, DiffRow } from '@antiphon/shared/desk/messages';

const CONTEXT = 3;
/** Comparing more line pairs than this takes too long; then everything in between counts as changed. */
const MAX_PAIRS = 1_000_000;

const linesOf = (text: string) => (text ? text.replace(/\n$/, '').split('\n') : []);

/** What changed between two texts, with a few lines around it, and a gap between distant changes. */
export function diffRows(before: string, after: string): DiffRow[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const from = Math.max(0, start - CONTEXT);
  const kinds: [DiffRow['kind'], string][] = [
    ...a.slice(from, start).map((l): [DiffRow['kind'], string] => ['same', l]),
    ...middle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...a.slice(a.length - end, a.length - end + CONTEXT).map((l): [DiffRow['kind'], string] => ['same', l]),
  ];
  let [was, now] = [from, from];
  const rows = kinds.map(([kind, text]): DiffRow => {
    if (kind !== 'added') was++;
    if (kind !== 'gone') now++;
    return { kind, n: kind === 'gone' ? was : now, text };
  });
  const near = (i: number) => rows.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((r) => r.kind !== 'same');
  return rows.flatMap((r, i): DiffRow[] => (near(i) ? [r] : i > 0 && near(i - 1) ? [{ kind: 'gap', text: '' }] : []));
}

/** How a file was and is. Null = it wasn't, or isn't, there. Undefined = it can't be shown as text. */
export function fileChange(file: string, shown: string, before: string | null | undefined, after: string | null | undefined): DeskChanges['files'][number] {
  return {
    file,
    shown,
    isNew: before === null,
    isGone: after === null,
    rows: before === undefined || after === undefined ? [{ kind: 'gap', text: 'It can’t be shown as text.' }] : diffRows(before ?? '', after ?? ''),
  };
}

function middle(a: string[], b: string[]): [DiffRow['kind'], string][] {
  const old = a.map((l): [DiffRow['kind'], string] => ['gone', l]);
  const now = b.map((l): [DiffRow['kind'], string] => ['added', l]);
  if (!a.length || !b.length || a.length * b.length > MAX_PAIRS) return [...old, ...now];
  // How many lines are the same from here on, at most.
  const same = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) same[i][j] = a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
  }
  const out: [DiffRow['kind'], string][] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(['same', a[i++]]);
      j++;
    } else if (i < a.length && (j === b.length || same[i + 1][j] >= same[i][j + 1])) out.push(old[i++]);
    else out.push(now[j++]);
  }
  return out;
}
