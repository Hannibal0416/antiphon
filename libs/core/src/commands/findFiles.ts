import * as fs from 'node:fs';
import * as path from 'node:path';
import { findFiles } from '@antiphon/shared/findFiles';
import type { FoundFile } from '@antiphon/shared/panel/messages';
import { mention } from '../editor/attachments';
import { host, type ProjectFile } from '../host';

/** The user picks one of the first, or types more of the name. */
const MOST_FOUND = 30;
/** Of a large project too, each file can be found by its name. */
const MOST_FILES = 20_000;
/** A new list for each letter would take long in a large project. */
const KEPT_MS = 10_000;

/** Finds files of the project while the user types a name after an @. */
export class FileFinder {
  private kept: { files: PromiseLike<ProjectFile[]>; at: number } | undefined;

  /** `cwd` = where the agent works, because a path in a message begins there. */
  async find(text: string, cwd: string): Promise<FoundFile[]> {
    if (!this.kept || Date.now() - this.kept.at > KEPT_MS) this.kept = { files: host().projectFiles(MOST_FILES), at: Date.now() };
    const { kept } = this;
    const files = await Promise.resolve(kept.files).catch((err: unknown) => {
      if (this.kept === kept) this.kept = undefined;
      throw err;
    });
    const byPath = new Map(files.map((f) => [f.shown, f.file]));
    return findFiles([...byPath.keys()], text, MOST_FOUND).found.map((shown) => {
      const folder = path.dirname(shown);
      return { mention: mention({ path: fromThere(byPath.get(shown)!, shown, cwd) }), name: path.basename(shown), folder: folder === '.' ? '' : folder };
    });
  }
}

/** As short as the agent understands it. */
function fromThere(file: string, shown: string, cwd: string): string {
  const short = path.relative(cwd, file);
  if (short.split(path.sep)[0] !== '..' && !path.isAbsolute(short)) return short;
  // A run can work in a copy of the project. There, its own file is meant, and the one of the project must not be changed.
  const isInProject = !path.relative(file.slice(0, -shown.length), cwd).startsWith('..');
  return !isInProject && fs.existsSync(path.join(cwd, shown)) ? shown : file;
}
