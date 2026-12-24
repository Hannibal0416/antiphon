import * as fs from 'node:fs';
import * as path from 'node:path';
import { HELPER_AGENTS } from '../agents/common/abilities';
import { formatFrontmatter, getText, parseFrontmatter, setText, type Frontmatter } from '../library/frontmatter';
import { checkInside, isLink, writeWhole } from '../workflows/files';
import type { Assistant, AssistantSettings } from './api';

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_NOTE = 400;
const MAX_NOTES = 5;

/** The assistants of a project, each in a folder with its instructions and its memory. */
export class AssistantStore {
  private readonly root: string;
  private readonly dir: string;

  constructor(folder: string) {
    this.root = path.resolve(folder);
    this.dir = path.join(this.root, '.agents', 'antiphon', 'assistants');
  }

  list(): Assistant[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir).filter((n) => NAME.test(n)).sort();
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      try {
        const file = this.file(name, 'assistant.md');
        const f = parseFrontmatter(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
        const agent = getText(f, 'agent') ?? '';
        return [{
          name,
          file,
          description: getText(f, 'description') ?? '',
          agent: Object.hasOwn(HELPER_AGENTS, agent) ? (agent as Assistant['agent']) : '',
          model: getText(f, 'model') ?? '',
          instructions: f.body.trim(),
          memory: this.memory(name),
        }];
      } catch {
        return []; // not one of ours, or a link out of the project
      }
    });
  }

  get(name: string): Assistant {
    const found = this.list().find((a) => a.name === name);
    if (!found) throw new Error(`there is no assistant called ${name}`);
    return found;
  }

  save(old: string | undefined, s: AssistantSettings): void {
    const name = s.name.trim();
    if (!NAME.test(name)) throw new Error('write a name with small letters, digits and hyphens, such as billing-expert');
    if (!s.instructions.trim()) throw new Error('write what it should know or do');
    if (s.agent && !Object.hasOwn(HELPER_AGENTS, s.agent)) throw new Error('choose an agent');
    if (old !== undefined) this.get(old);
    if (name !== old) {
      if (fs.existsSync(path.join(this.dir, name))) throw new Error('there already is one with this name');
      if (old !== undefined) fs.renameSync(this.folder(old), this.folder(name));
    }
    const f: Frontmatter = { entries: [], body: `${s.instructions.trim()}\n` };
    setText(f, 'description', s.description.replace(/\s+/g, ' ').trim());
    if (s.agent) setText(f, 'agent', s.agent);
    if (s.agent && s.model) setText(f, 'model', s.model);
    writeWhole(this.file(name, 'assistant.md'), formatFrontmatter(f));
  }

  saveMemory(name: string, memory: string, before: string): void {
    this.get(name);
    if (this.memory(name) !== before) throw new Error('it learned something in the meantime. Copy your text and open its memory again');
    writeWhole(this.file(name, 'memory.md'), memory.trim() ? `${memory.trim()}\n` : '');
  }

  /** Adds what it wants to remember, with the date. Returns what was new. */
  learn(name: string, notes: string[], day = new Date()): string[] {
    this.get(name);
    const memory = this.memory(name);
    const fresh = cleanNotes(notes).filter((n) => !memory.includes(n));
    if (fresh.length) {
      const date = day.toLocaleDateString('sv'); // 2026-12-24
      writeWhole(this.file(name, 'memory.md'), `${[memory, ...fresh.map((n) => `- ${date}: ${n}`)].filter(Boolean).join('\n')}\n`);
    }
    return fresh;
  }

  /** For the Trash. */
  folder(name: string): string {
    if (!NAME.test(name)) throw new Error(`there is no assistant called ${name}`);
    const dir = path.join(this.dir, name);
    checkInside(this.root, dir);
    if (isLink(dir)) throw new Error('its folder is a link');
    return dir;
  }

  private memory(name: string): string {
    const file = this.file(name, 'memory.md');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim() : '';
  }

  private file(name: string, file: string): string {
    const full = path.join(this.folder(name), file);
    checkInside(this.root, full);
    return full;
  }
}

/** Each on one line, and not too much at once. */
export const cleanNotes = (notes: unknown): string[] =>
  (Array.isArray(notes) ? notes : [])
    .map((n) => String(n).replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE))
    .filter(Boolean)
    .slice(0, MAX_NOTES);
