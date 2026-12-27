import type { EditorContext } from './editorNote';

/** The file that the user has open next to the chat. Only an app with an editor has one. */
export interface EditorShare {
  /** What goes along with the next message; undefined if there is nothing, or the user doesn't want it. */
  readonly current: EditorContext | undefined;
  /** Leaves it out until the user opens another file or selects something else. */
  dismiss(): void;
  /** Shows it again in the chats. */
  refresh(): void;
  /** The file, saved, with the selected lines, for adding it to a message; undefined if none is open. */
  file(): Promise<{ path: string; lines?: [number, number] } | undefined>;
}
