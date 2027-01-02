import * as fs from 'node:fs/promises';
import { pictureType } from '@antiphon/shared/previews';

/** A larger one would hold up the messages to the page. */
const MOST_BYTES = 10 * 1024 * 1024;

/**
 * A file as a picture for the page, or why it can't be shown. What counts is the file that a link leads to:
 * a name such as `a.png` must not get a key or a password read.
 */
export async function readPicture(file: string): Promise<{ data: string } | { why: 'gone' | 'large' | 'unknown' }> {
  try {
    const real = await fs.realpath(file);
    const type = pictureType(real);
    const stat = await fs.stat(real);
    if (!type || !stat.isFile()) return { why: 'unknown' };
    if (stat.size > MOST_BYTES) return { why: 'large' };
    return { data: `data:${type};base64,${(await fs.readFile(real)).toString('base64')}` };
  } catch (err) {
    return { why: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'unknown' };
  }
}
