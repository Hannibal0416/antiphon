import * as path from 'node:path';
import type { Place, ToolInfo } from './protocol';

/**
 * Bytes as letters, one for each. So what isn't touched stays as it is, also in files that are not UTF-8.
 */
const letters = (b: Buffer) => b.toString('latin1');
const encoded = (s: string) => letters(Buffer.from(s, 'utf8'));

/** How the lines of a text end; undefined if it has only one. */
function ends(text: string): 'crlf' | 'lf' | 'mixed' | undefined {
  const all = text.split('\n').length - 1;
  const crlf = text.split('\r\n').length - 1;
  return all === 0 ? undefined : crlf === all ? 'crlf' : crlf === 0 ? 'lf' : 'mixed';
}

/** Without carriage returns, with a way back to the places in the text itself. */
function simple(text: string) {
  const cut: number[] = [];
  const plain = text.replace(/\r\n/g, (_, at: number) => (cut.push(at - cut.length), '\n'));
  return { plain, at: (n: number) => n + cut.filter((c) => c < n).length };
}

/** Where an edit is in a file: at the line that the agent names, or else at the only place with this text. */
function placeOf(text: string, after: string, { new_line, line_prefix }: Place): number | undefined {
  if (new_line) {
    const lines = text.split('\n').slice(0, new_line - 1);
    const at = lines.reduce((sum, l) => sum + l.length + 1, 0) + encoded(line_prefix ?? '').length;
    if (at <= text.length && text.startsWith(after, at)) return at;
  }
  const at = after ? text.indexOf(after) : -1;
  return at >= 0 && text.indexOf(after, at + 1) < 0 ? at : undefined;
}

/**
 * A file as it was before an edit that is in it: null = there was none; undefined = that can't be told for sure.
 * `madeNew` says whether an edit of nothing made the file, or filled an empty one.
 */
export function undone(now: Buffer | null, t: ToolInfo, file: string, cwd: string, madeNew?: (t: ToolInfo) => boolean): Buffer | null | undefined {
  const diffs = (t.content ?? []).flatMap((c) => (c.type === 'diff' && path.resolve(cwd, c.path) === file ? [c] : []));
  if (!diffs.length) return undefined;
  let text = now && letters(now);
  for (const c of diffs.reverse()) {
    const places: Place[] = c._meta?.details ?? [{ old_string: c.oldText, new_string: c.newText }];
    for (const p of [...places].reverse()) {
      // The agent could not read all of it, so it doesn't know what was there.
      if (p.old_string?.includes('\uFFFD')) return undefined;
      const before = p.old_string && encoded(p.old_string);
      if (text === null) {
        if (p.new_string || !before) return undefined;
        text = before; // it was deleted
        continue;
      }
      const { plain, at } = simple(text);
      const after = simple(encoded(p.new_string)).plain;
      const whole = plain === after;
      if (whole && !before) {
        const isNew = before === null || madeNew?.(t);
        if (isNew === undefined) return undefined;
        text = isNew ? null : '';
        continue;
      }
      const from = whole ? 0 : placeOf(plain, after, p);
      if (from === undefined) return undefined;
      const [start, end] = [at(from), at(from + after.length)];
      const put = withEnds(before ?? '', ends(text.slice(start, end)) ?? ends(text));
      if (put === undefined) return undefined;
      text = text.slice(0, start) + put + text.slice(end);
    }
  }
  return text === null ? null : Buffer.from(text, 'latin1');
}

/** Agents leave out how lines end. */
function withEnds(text: string, how: ReturnType<typeof ends>): string | undefined {
  if (ends(text) !== 'lf' || how === 'lf' || how === undefined) return text;
  return how === 'crlf' ? text.replace(/\n/g, '\r\n') : undefined;
}
