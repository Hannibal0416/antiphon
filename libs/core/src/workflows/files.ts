import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';

/** Replaces a file in one go, so a crash never leaves half of it. */
export function writeWhole(file: string, text: string, mode = 0o644): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(temp, text, { flag: 'wx', mode: fs.existsSync(file) ? fs.statSync(file).mode : mode });
    fs.renameSync(temp, file);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

/** Stops if a link somewhere below `root` leads out of it: a project can come from anyone. */
export function checkInside(root: string, file: string): void {
  const inside = path.relative(root, file);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw new Error(`${file} is not inside ${root}`);
  const real = fs.realpathSync(root);
  let at = root;
  for (const part of inside.split(path.sep)) {
    at = path.join(at, part);
    if (!isLink(at)) continue;
    const target = fs.existsSync(at) ? fs.realpathSync(at) : '';
    if (!target.startsWith(real + path.sep)) throw new Error(`${at} is a link to a place outside ${root}`);
  }
}

export function isLink(file: string): boolean {
  return fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}
