import * as fs from 'node:fs';
import * as path from 'node:path';
import { shipped } from '../host';
import type { PackedAssistant } from '@antiphon/shared/assistants/api';
import { readAssistant } from './package';

/** Assistants that come with the extension, next to its workflows. They fit any project; what the user adds is a copy. */
const folder = () => shipped('ready-made', 'assistants');

export const listReady = (dir = folder()): PackedAssistant[] =>
  fs
    .readdirSync(dir)
    .filter((id) => fs.existsSync(path.join(dir, id, 'assistant.md')))
    .sort()
    .map((id) => readAssistant(path.join(dir, id), []));

/** The page only names it, so it can't lead to another folder. */
export function readReady(id: string, dir = folder()): PackedAssistant {
  const found = listReady(dir).find((a) => a.name === id);
  if (!found) throw new Error(`there is no ready-made assistant "${id}"`);
  return found;
}
