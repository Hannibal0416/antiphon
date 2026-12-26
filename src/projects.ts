import * as fs from 'node:fs';
import * as path from 'node:path';
import { expandHome } from './config';
import { tilde } from './util';

/** Where /newcode makes new projects, unless the user chose another place under Preferences. */
export const PROJECTS_FOLDER = '~/workspace';

/** The folder as a full path. A relative one would depend on the window that reads it. */
export function projectsFolder(setting: string): string {
  const folder = expandHome(setting.trim() || PROJECTS_FOLDER);
  if (!path.isAbsolute(folder)) throw new Error('the folder for new projects has to be a whole path, such as ~/workspace');
  return path.resolve(folder);
}

/**
 * The name comes from a chat message, so only what can't mean another place or a hidden folder. VS Code would take a
 * folder that ends in ".code-workspace" for a file.
 */
export const isProjectName = (name: string): boolean => /^[a-z0-9][\w.-]{0,99}$/i.test(name) && !/\.code-workspace$/i.test(name);

/**
 * Makes the folder of a project, or finds the one that is there, in which nothing is changed. macOS takes "Shop" and
 * "shop" for the same folder, so the name that is on the disk counts. A link that leads out of the projects folder is
 * refused: whoever writes in the chat should only get to what is in there.
 */
export function makeProject(projects: string, name: string): { folder: string; isNew: boolean } {
  if (!isProjectName(name)) throw new Error(`“${name}” can't be the name of a project`);
  fs.mkdirSync(projects, { recursive: true });
  try {
    fs.mkdirSync(path.join(projects, name));
    return { folder: path.join(projects, name), isNew: true };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  const names = fs.readdirSync(projects);
  const folder = path.join(projects, names.includes(name) ? name : (names.find((n) => n.toLowerCase() === name.toLowerCase()) ?? name));
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${tilde(folder)} is there already and is not a folder`);
  if (!fs.realpathSync.native(folder).startsWith(fs.realpathSync.native(projects) + path.sep))
    throw new Error(`${tilde(folder)} is a link to a folder outside of ${tilde(projects)}, so it can only be opened on the Mac`);
  return { folder, isNew: false };
}

/** Also through a link, or written with other capitals. */
export function isSameFolder(a: string, b: string): boolean {
  if (!a || !b) return false;
  try {
    return a === b || fs.realpathSync.native(a) === fs.realpathSync.native(b);
  } catch {
    return false;
  }
}
