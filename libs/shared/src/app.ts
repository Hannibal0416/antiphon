/** What the app around Antiphon has. The pages leave out what it doesn't. */
export interface AppHas {
  /** The microphone, and answers that are read aloud. */
  voice: boolean;
  /** Pictures of its windows and of the screen. */
  screen: boolean;
  /** An editor of its own. */
  editor: boolean;
  /** It shows files next to a chat, and the open one and what is selected there can go along with a message. */
  openFiles: boolean;
  /** A browser of its own, on whose pages the user can comment from a chat. The desktop app has them next to the chat instead. */
  pages: boolean;
  /** The panel of Claude Code, which can open a conversation too. */
  claudePanel: boolean;
  /** A page of its own where the user says which folders are trusted. */
  trustPage: boolean;
  /** It is on the Mac itself. A phone shows a chat too, but not what changes the Mac or belongs to its windows. */
  mac: boolean;
  /** The page for the user's iPhone and iPad can reach it. */
  phone: boolean;
  /** It runs on the user's own Mac, so it can keep that one awake. */
  awake: boolean;
  /** A file can be shown to the user in the Finder, or in the list of files of an editor. */
  finder: boolean;
  /** What the user deletes can be brought back. */
  trash: boolean;
  /** The browser that agents use can have a window, and the user sees it. Without one, they only see pictures of it. */
  browserWindow: boolean;
}
