import * as fs from 'node:fs';
import * as path from 'node:path';
import { HELPER_AGENTS } from '@antiphon/shared/agents/common/abilities';
import { formatFrontmatter, getText, parseFrontmatter, setText, type Frontmatter } from '@antiphon/shared/library/frontmatter';
import { checkInside, isLink, writeWhole } from '../workflows/files';
import { changeNotes, cleanNotes, editNotes, plainNote, readNotes } from '../memory/notes';
import type { Assistant, AssistantSettings } from '@antiphon/shared/assistants/api';

export const MAX_NAME = 40;
const NAME = new RegExp(`^[a-z0-9][a-z0-9-]{0,${MAX_NAME - 1}}$`);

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
      names = fs
        .readdirSync(this.dir)
        .filter((n) => NAME.test(n))
        .sort();
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      try {
        const file = this.file(name, 'assistant.md');
        return [{ name, file, ...parseAssistant(fs.readFileSync(file, 'utf8')), memory: this.memory(name) }];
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
    writeWhole(this.file(name, 'assistant.md'), formatAssistant(s));
  }

  saveMemory(name: string, memory: string, before: string): void {
    this.get(name);
    editNotes(this.file(name, 'memory.md'), (now) => {
      if (now !== before) throw new Error('it learned something in the meantime. Copy your text and open its memory again');
      return { text: memory.trim() };
    });
  }

  /** Adds what it wants to remember, with the date. Returns what was new. */
  learn(name: string, notes: string[], day = new Date()): string[] {
    this.get(name);
    const { added } = editNotes(this.file(name, 'memory.md'), (text) => changeNotes(text, { add: cleanNotes(notes) }, day));
    return added.map((l) => plainNote(l).slice('2026-12-24: '.length));
  }

  /** Takes out notes that are written exactly like this. Returns those that were there. */
  forget(name: string, notes: string[]): string[] {
    this.get(name);
    return editNotes(this.file(name, 'memory.md'), (text) => changeNotes(text, { remove: notes })).removed.map(plainNote);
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
    return readNotes(this.file(name, 'memory.md'));
  }

  private file(name: string, file: string): string {
    const full = path.join(this.folder(name), file);
    checkInside(this.root, full);
    return full;
  }
}

/** What is in an assistant.md. The name is the one of its folder. */
export function parseAssistant(text: string): Omit<AssistantSettings, 'name'> {
  const f = parseFrontmatter(text);
  const agent = getText(f, 'agent') ?? '';
  const known = Object.hasOwn(HELPER_AGENTS, agent);
  const manages = getText(f, 'manages_runs') === 'true';
  return {
    description: getText(f, 'description') ?? '',
    agent: known ? (agent as AssistantSettings['agent']) : '',
    // A model means nothing to another agent.
    model: known ? (getText(f, 'model') ?? '') : '',
    ...((getText(f, 'sees_runs') === 'true' || manages) && { seesRuns: true }),
    ...(manages && { managesRuns: true }),
    instructions: f.body.trim(),
  };
}

export function formatAssistant(s: AssistantSettings): string {
  const f: Frontmatter = { entries: [], body: `${s.instructions.trim()}\n` };
  setText(f, 'description', s.description.replace(/\s+/g, ' ').trim());
  if (s.agent) setText(f, 'agent', s.agent);
  if (s.agent && s.model) setText(f, 'model', s.model);
  // Who manages them sees them too.
  if (s.managesRuns) setText(f, 'manages_runs', 'true');
  else if (s.seesRuns) setText(f, 'sees_runs', 'true');
  return formatFrontmatter(f);
}
