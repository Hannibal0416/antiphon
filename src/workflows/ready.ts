import * as fs from 'node:fs';
import * as path from 'node:path';
import { shipped } from '../host';
import type { ReadyWorkflow } from '@antiphon/shared/workflows/api';
import { stepName } from '@antiphon/shared/workflows/edit';
import { MANIFEST, readPackage, type Package } from './package';

/**
 * Workflows that come with the extension, so that nobody has to begin with an empty page. They are folders like
 * those others share, and are imported the same way: what the user gets is a copy of their own.
 */
const folder = () => shipped('ready-made', 'workflows');

const idsIn = (dir: string) =>
  fs
    .readdirSync(dir)
    .filter((id) => fs.existsSync(path.join(dir, id, MANIFEST)))
    .sort();

export function listReady(dir = folder()): ReadyWorkflow[] {
  return idsIn(dir).map((id) => {
    const { workflow: w } = readPackage(path.join(dir, id));
    return { id, description: w.description, steps: w.steps.map((s, i) => s.title || stepName(w, i)) };
  });
}

/** The page only names it, so it can't lead to another folder. */
export function readReady(id: string, dir = folder()): Package {
  if (!idsIn(dir).includes(id)) throw new Error(`there is no ready-made workflow "${id}"`);
  return readPackage(path.join(dir, id));
}
