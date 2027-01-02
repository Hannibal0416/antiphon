/** What a shared note is about: the user, in all projects, or the project that is open. */
export type About = 'user' | 'project';

/** How many characters of notes there can be. All of them go along with each new conversation, so they have to stay few. */
export const MEMORY_LIMITS: Record<About, number> = { user: 2000, project: 4000 };

export interface SharedNotes {
  about: About;
  /** A Markdown list. */
  text: string;
  limit: number;
  /** Why they can't be read. */
  problem?: string;
}

export interface MemoryApi {
  /** Without an open folder, only those about the user. */
  'memory.read'(): { on: boolean; lists: SharedNotes[] };
  /** `before` is what the page showed, so nothing that was noted meanwhile is lost. */
  'memory.save'(p: { about: About; text: string; before: string }): void;
  /** Takes notes of an assistant over, as they are written there. */
  'memory.move'(p: { assistant: string; notes: { note: string; about: About }[] }): void;
}
