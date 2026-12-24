const CONTEXT = 3;
/** Comparing more line pairs than this takes too long; then everything in between counts as changed. */
const MAX_PAIRS = 1_000_000;

const linesOf = (text: string) => (text ? text.replace(/\n$/, '').split('\n') : []);

/** What changed between two texts: lines starting with '+', '-' or ' ', and an empty line between distant changes. */
export function lineDiff(before: string, after: string): string[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const all = [
    ...a.slice(Math.max(0, start - CONTEXT), start).map((l) => ` ${l}`),
    ...middle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...a.slice(a.length - end, a.length - end + CONTEXT).map((l) => ` ${l}`),
  ];
  const near = (i: number) => all.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((l) => l[0] !== ' ');
  return all.flatMap((l, i) => (near(i) ? [l] : i > 0 && near(i - 1) ? [''] : []));
}

function middle(a: string[], b: string[]): string[] {
  const old = a.map((l) => `-${l}`);
  const now = b.map((l) => `+${l}`);
  if (!a.length || !b.length || a.length * b.length > MAX_PAIRS) return [...old, ...now];
  // How many lines are the same from here on, at most.
  const same = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) same[i][j] = a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(` ${a[i++]}`);
      j++;
    } else if (i < a.length && (j === b.length || same[i + 1][j] >= same[i][j + 1])) out.push(old[i++]);
    else out.push(now[j++]);
  }
  return out;
}
