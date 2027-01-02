/** What a shared note is about: the user, in all projects, or the project that is open. */
export type About = 'user' | 'project';

/** How many characters of notes there can be. All of them go along with each new conversation, so they have to stay few. */
export const MEMORY_LIMITS: Record<About, number> = { user: 2000, project: 4000 };
