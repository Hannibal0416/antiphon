import * as path from 'node:path';
import type { ScreenComments } from '@antiphon/shared/screen/comments';

/** Something that waits to go along with the next message, spoken or typed. */
export type Attachment = AttachedFile | AttachedPart;

/** A part of a web page that the user picked without a comment. */
export interface AttachedPart {
  id: number;
  label: string;
  part: ScreenComments;
}

export interface AttachedFile {
  id: number;
  label: string;
  path: string;
  /** 1-based inclusive line range, when only a selection was added. */
  lines?: [number, number];
}

/** Claude Code reads "@path" in a message as "include this file". */
export function mention(a: Pick<AttachedFile, 'path' | 'lines'>): string {
  const target = a.lines ? `${a.path}#L${a.lines[0]}-${a.lines[1]}` : a.path;
  if (target.includes('"')) return `Attached file: ${target}`;
  return /\s/.test(target) ? `@"${target}"` : `@${target}`;
}

export function attachmentLabel(file: string, lines?: [number, number]): string {
  const name = path.basename(file);
  return lines ? `${name}:${lines[0]}-${lines[1]}` : name;
}
