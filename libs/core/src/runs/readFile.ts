import * as fs from 'node:fs';
import * as path from 'node:path';
import { isMarkdown } from '@antiphon/shared/previews';
import type { Run } from '@antiphon/shared/runs/api';

const MOST_BYTES = 1_000_000;

/** A Markdown file that a run made or changed, for the page. Nothing else can be read this way, wherever a link in the folder leads. */
export async function readRunFile(run: Pick<Run, 'files' | 'cwd' | 'folder'>, name: string): Promise<string> {
  if (!isMarkdown(name) || !run.files?.some((f) => f.path === name && !f.gone)) throw new Error('it is not a Markdown file that this run made or changed');
  const folder = run.cwd ?? run.folder;
  const real = (file: string) =>
    fs.promises.realpath(file).catch(() => {
      throw new Error('the file is no longer there');
    });
  const [top, file] = [await real(folder), await real(path.resolve(folder, name))];
  if (!file.startsWith(top + path.sep)) throw new Error('the file is outside of the folder where the run works');
  const stat = await fs.promises.stat(file);
  if (!stat.isFile()) throw new Error('it is not a file');
  if (stat.size > MOST_BYTES) throw new Error('the file is too large to show here. Open it under Files');
  return fs.promises.readFile(file, 'utf8');
}
