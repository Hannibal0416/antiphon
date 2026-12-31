import * as fs from 'node:fs';
import * as path from 'node:path';

/** The path of a file in the project, or undefined if it isn't there or leads out of it, also through a link. */
export function pathInProject(folder: string, file: string): string | undefined {
  try {
    const name = path.relative(fs.realpathSync(folder), fs.realpathSync(path.resolve(folder, file)));
    return name && name !== '..' && !name.startsWith(`..${path.sep}`) && !path.isAbsolute(name) ? name : undefined;
  } catch {
    return undefined;
  }
}
