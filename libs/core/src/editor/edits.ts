import * as fs from 'node:fs';
import * as path from 'node:path';

/** What a file edit would do, worked out before it happens. Lines end in \n throughout. */
export interface Proposal {
  file: string;
  /** Null for a new file. */
  original: string | null;
  proposed: string;
}

export const MAX_BYTES = 2 * 1024 * 1024;
const lf = (s: string) => s.replace(/\r\n/g, '\n');

/** The file's text; null if it doesn't exist, undefined if it can't be shown as plain UTF-8 text. */
export function readText(file: string): string | null | undefined {
  try {
    if (fs.statSync(file).size > MAX_BYTES) return undefined;
    return textOf(fs.readFileSync(file));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
  }
}

/** The same for what was read already, such as from git. */
export function textOf(data: Buffer): string | undefined {
  try {
    const text = data.length > MAX_BYTES ? '\0' : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    return text.includes('\0') || text.startsWith('\uFEFF') ? undefined : lf(text);
  } catch {
    return undefined;
  }
}

/** Undefined if this isn't an edit, or we can't tell exactly what it would do. */
export function propose(toolName: string, input: Record<string, unknown>, cwd: string): Proposal | undefined {
  if ((toolName !== 'Edit' && toolName !== 'Write') || typeof input.file_path !== 'string') return undefined;
  const file = path.resolve(cwd, input.file_path);
  const original = readText(file);
  if (original === undefined) return undefined;
  if (toolName === 'Write') {
    return typeof input.content === 'string' ? { file, original, proposed: lf(input.content) } : undefined;
  }
  if (typeof input.old_string !== 'string' || typeof input.new_string !== 'string') return undefined;
  const proposed = replace(original ?? '', lf(input.old_string), lf(input.new_string), input.replace_all === true);
  return proposed === undefined ? undefined : { file, original, proposed };
}

function replace(text: string, from: string, to: string, all: boolean): string | undefined {
  if (from === '') return text === '' ? to : undefined;
  const parts = text.split(from);
  if (parts.length === 1 || (parts.length > 2 && !all)) return undefined;
  if (to === '' && !from.endsWith('\n') && text.includes(`${from}\n`)) {
    // Claude Code removes the rest of the line break too when it deletes text.
    return parts.length === 2 ? text.split(`${from}\n`).join('') : undefined;
  }
  return parts.join(to);
}

/**
 * The tool input that makes the file what the user turned the proposal into.
 * Undefined = they didn't change it; 'none' = they undid all of it.
 */
export function editedInput(toolName: string, input: Record<string, unknown>, p: Proposal, text: string): Record<string, unknown> | 'none' | undefined {
  const edited = lf(text);
  if (edited === p.proposed) return undefined;
  if (edited === (p.original ?? '')) return 'none';
  if (toolName === 'Write') return { ...input, content: edited };
  return { ...input, old_string: p.original ?? '', new_string: edited, replace_all: false };
}
