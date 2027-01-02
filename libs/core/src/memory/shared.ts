import * as path from 'node:path';
import { MEMORY_LIMITS, type About } from '@antiphon/shared/memory/api';
import { folderKey, sharedDir } from '../live/files';
import { changeNotes, editNotes, newest, plainNote, readNotes, type Changed } from './notes';

/** Only for the user: these notes say things about them. */
const PRIVATE = 0o600;

/** What was changed, to take it back. */
export type NotesChange = Omit<Changed, 'text'> & { about: About };

/**
 * What every agent and assistant knows from the start, whoever noted it. It is next to the other files that all apps share
 * and never in the project, so nobody commits it by mistake.
 */
export class SharedMemory {
  constructor(
    /** The project's own folder, also for a run that works in a copy of it. Undefined without an open folder. */
    private readonly folder: string | undefined,
    private readonly dir = sharedDir('memory'),
  ) {}

  read(about: About): string {
    const file = this.file(about);
    return file ? readNotes(file) : '';
  }

  /** One step: with a note that can't be removed, or too many characters, nothing is changed. */
  change(about: About, { add = [], remove = [] }: { add?: string[]; remove?: string[] }, day?: Date): NotesChange & { size: number } {
    const made = this.edit(about, (text) => {
      const unknown = remove.filter((n) => !changeNotes(text, { remove: [n] }).removed.length);
      if (unknown.length) throw new Error(`there is no note “${unknown[0]}”, so nothing was changed. ${listed(text)}`);
      const change = changeNotes(text, { add, remove }, day);
      const over = change.text.length - MEMORY_LIMITS[about];
      // The user can have written more by hand. Making that shorter is always fine.
      if (over > 0 && change.text.length >= text.length)
        throw new Error(
          `there is no room: that is ${over} characters over the limit of ${MEMORY_LIMITS[about]}, so nothing was changed. Call it again, and in the same call also remove notes that are outdated, or replace several with a shorter one. ${listed(text)}`,
        );
      return change;
    });
    return { about, added: made.added, removed: made.removed, size: made.text.length };
  }

  /** What the user wrote on the page. */
  save(about: About, text: string, before: string): void {
    this.edit(about, (now) => {
      if (now !== before) throw new Error('something was noted in the meantime. Copy your text and press Undo changes');
      const wanted = text.trim();
      const over = wanted.length - MEMORY_LIMITS[about];
      if (over > 0 && wanted.length >= now.length) throw new Error(`that is ${over} characters over the limit of ${MEMORY_LIMITS[about]}`);
      return { text: wanted };
    });
  }

  /** All of them or none. */
  addAll(notes: { note: string; about: About }[]): void {
    const done: NotesChange[] = [];
    try {
      for (const about of ['user', 'project'] as const) {
        const add = notes.filter((n) => n.about === about).map((n) => n.note);
        if (add.length) done.push(this.change(about, { add }));
      }
    } catch (err) {
      for (const change of done) this.undo(change);
      throw err;
    }
  }

  get hasProject(): boolean {
    return !!this.folder;
  }

  /** Takes back only this change, whatever was noted since. False if nothing of it was left to take back. */
  undo({ about, added, removed }: NotesChange): boolean {
    let did = false;
    this.edit(about, (text) => {
      const lines = text.split('\n').filter((l) => !added.includes(l));
      const back = removed.filter((l) => !lines.some((x) => plainNote(x) === plainNote(l)));
      const now = [...lines, ...back].join('\n').trim();
      did = now !== text;
      return { text: now };
    });
    return did;
  }

  /** All of it, for an agent. Empty if there is nothing. */
  forAgent(): string {
    const part = (about: About, title: string) => {
      const text = newest(this.read(about), MEMORY_LIMITS[about]);
      return text && `${title}:\n${text}`;
    };
    return [part('user', 'About the user'), part('project', 'About this project')].filter(Boolean).join('\n\n');
  }

  private edit<T extends { text: string }>(about: About, work: (text: string) => T): T {
    const file = this.file(about);
    if (!file) throw new Error('no folder is open, so there is no project to note something about');
    return editNotes(file, work, PRIVATE);
  }

  private file(about: About): string | undefined {
    if (about === 'user') return path.join(this.dir, 'user.md');
    return this.folder && path.join(this.dir, 'projects', `${folderKey(this.folder)}.md`);
  }
}

const listed = (text: string) => (text ? `The notes are:\n${text}` : 'There are no notes.');
