import * as fs from 'node:fs';
import * as path from 'node:path';
import { freeName } from '@antiphon/shared/workflows/edit';
import { readFile, writePackage } from '../workflows/package';
import type { Assistant, PackedAssistant } from '@antiphon/shared/assistants/api';
import { formatAssistant, MAX_NAME, parseAssistant } from './store';

const FILE = 'assistant.md';
const MEMORY = 'memory.md';

/** Which files of an export are there already, to ask before they are replaced. */
export function filesThere(dir: string, memory: boolean): string[] {
  return [FILE, ...(memory ? [MEMORY] : [])].filter((f) => fs.existsSync(path.join(dir, f)));
}

/** Notes can say things about people and the project, so they only go along if `memory` is on. */
export function exportAssistant(dir: string, a: Assistant, memory: boolean): void {
  if (fs.existsSync(dir) && fs.realpathSync(dir) === fs.realpathSync(path.dirname(a.file))) throw new Error('this is where it is kept. Choose another folder');
  // Whoever gets the folder would get those notes too. They may be all there is of them, so they aren't deleted.
  if (!memory && fs.existsSync(path.join(dir, MEMORY))) throw new Error(`there is a ${MEMORY} in ${dir} already, which would be shared with it. Choose another folder, or delete that file first`);
  writePackage(dir, new Map([[FILE, formatAssistant(a)], ...(memory ? [[MEMORY, `${a.memory}\n`] as const] : [])]));
}

/** Reads a folder with an assistant, or the file in it. Its name is the one of the folder, or a free one like it. */
export function readAssistant(chosen: string, taken: string[]): PackedAssistant {
  const dir = fs.statSync(chosen).isDirectory() ? chosen : path.dirname(chosen);
  if (!fs.existsSync(path.join(dir, FILE))) throw new Error(`there is no ${FILE} in ${dir}`);
  const settings = parseAssistant(readFile(dir, FILE));
  if (!settings.instructions) throw new Error(`${FILE} has no instructions`);
  const memory = fs.existsSync(path.join(dir, MEMORY)) ? readFile(dir, MEMORY).trim() : '';
  const name = nameFrom(path.basename(path.resolve(dir)), MAX_NAME);
  // Leaves room for a number.
  return { ...settings, name: taken.includes(name) ? freeName(nameFrom(name, MAX_NAME - 3), taken) : name, memory };
}

const nameFrom = (folder: string, length: number) =>
  folder
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, length)
    .replace(/-$/, '') || 'assistant';
