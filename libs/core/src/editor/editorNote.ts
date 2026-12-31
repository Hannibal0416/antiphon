/** What the user is looking at in the editor. */
export interface EditorContext {
  /** Shown on the chip: the file name, or "3 lines selected". */
  label: string;
  /** Full path, or the title of an unsaved file. */
  file: string;
  unsaved: boolean;
  selection?: { from: number; to: number; text: string };
}

const MAX_SELECTION = 20_000;

/**
 * The note that goes with a message, in the same form Claude Code's own
 * extension uses. Only the name of an open file is sent (Claude reads it if it
 * needs to); selected text is sent as is.
 */
export function editorNote(c: EditorContext): string {
  const maybe = 'This may or may not be related to the current task.';
  if (!c.selection) {
    const unsaved = c.unsaved ? ' It has unsaved changes that are not on disk yet.' : '';
    return `<ide_opened_file>The user opened the file ${c.file} in the IDE.${unsaved} ${maybe}</ide_opened_file>`;
  }
  const { from, to, text } = c.selection;
  const cut = text.length > MAX_SELECTION;
  const body = text.slice(0, MAX_SELECTION).replaceAll('</ide_selection>', '<\\/ide_selection>');
  const more = cut ? '\n[Selection cut off here. Read the file for the rest.]' : '';
  return `<ide_selection>The user selected the lines ${from} to ${to} from ${c.file}:\n${body}${more}\n\n${maybe}</ide_selection>`;
}

/** Removes those notes again, for showing earlier messages. */
export function stripEditorNotes(text: string): string {
  return text.replace(
    /<(ide_opened_file|ide_selection|shared_screen|files_rewound|agent_team|user_assistants|antiphon_tools|create_request|voice_conversation|permission_mode|screen_comments|picked_parts)>[\s\S]*?<\/\1>\s*/g,
    '',
  );
}
