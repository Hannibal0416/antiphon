import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isOwnPage } from '@antiphon/core/design/ownPage';
import { isPageFile } from '@antiphon/shared/desk/pages';
import { pathInProject } from '../inProject';
import { typeOf } from './sealed';

// An HTML file that the user opened by its address. It can use the web, unlike a preview in Files, so it must not get to
// the user's other files: it could send them away. A browser keeps it from reading files too, but Electron doesn't.

/** What can be shown next to a chat: a page from a server on this computer, or an HTML file. */
export const canShow = (url: string): boolean => isOwnPage(url) || (URL.canParse(url) && isPageFile(new URL(url)));

/** The path in a `file:` address, or undefined for another kind. */
export function pathOf(url: string): string | undefined {
  try {
    return fileURLToPath(url);
  } catch {
    return undefined;
  }
}

/** The folder that a page can load from: its project, or its own folder if it is in no project. */
export function rootOf(folder: string, url: string): string | undefined {
  const file = pathOf(url);
  if (!file) return undefined;
  try {
    return pathInProject(folder, file) ? fs.realpathSync(folder) : path.dirname(fs.realpathSync(file));
  } catch {
    return undefined;
  }
}

/** The file at this address, if a page is made of such a kind, and it is in this folder, also after links are followed. */
export function partOf(root: string, url: string): { file: string; type: string } | undefined {
  const at = pathOf(url);
  const name = at && pathInProject(root, at);
  if (!name) return undefined;
  const file = path.join(fs.realpathSync(root), name);
  const type = typeOf(file);
  return type && fs.statSync(file).isFile() ? { file, type } : undefined;
}

/** How a comment calls the page: by its path in the project, or its name. */
export function nameOf(folder: string, url: string): string | undefined {
  const file = pathOf(url);
  return file && (pathInProject(folder, file) ?? path.basename(file));
}
