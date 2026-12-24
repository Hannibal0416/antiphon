import * as path from 'node:path';

/** A file waiting to go along with the next message, spoken or typed. */
export interface Attachment {
  id: number;
  label: string;
  path: string;
  /** 1-based inclusive line range, when only a selection was added. */
  lines?: [number, number];
}

/** Claude Code reads "@path" in a message as "include this file". */
export function mention(a: Pick<Attachment, 'path' | 'lines'>): string {
  const target = a.lines ? `${a.path}#L${a.lines[0]}-${a.lines[1]}` : a.path;
  if (target.includes('"')) return `Attached file: ${target}`;
  return /\s/.test(target) ? `@"${target}"` : `@${target}`;
}

export function attachmentLabel(file: string, lines?: [number, number]): string {
  const name = path.basename(file);
  return lines ? `${name}:${lines[0]}-${lines[1]}` : name;
}
