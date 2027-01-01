import { host } from '../host';
import type { EditorContext } from './editorNote';

/** The file that the user has open next to the chat. Only an app that shows files has one. */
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

/** What is the same wherever the file is open: whether the user wants it to go along at all, and not any more this one. */
export abstract class OpenFile implements EditorShare {
  private dismissed: { file: string; selection: string } | undefined;

  constructor(private readonly onChange: (c: EditorContext | undefined) => void) {}

  /** What the user looks at now, whether they want to share it or not. */
  protected abstract read(): EditorContext | undefined;
  abstract file(): Promise<{ path: string; lines?: [number, number] } | undefined>;

  refresh(): void {
    this.onChange(this.current);
  }

  dismiss(): void {
    const c = this.read();
    this.dismissed = c && { file: c.file, selection: selectionKey(c) };
    this.refresh();
  }

  get current(): EditorContext | undefined {
    if (!host().settings('antiphon').get('shareEditor', true)) return undefined;
    const c = this.read();
    if (!c || !this.dismissed) return c;
    const key = selectionKey(c);
    if (c.file === this.dismissed.file && (key === '' || key === this.dismissed.selection)) return undefined;
    this.dismissed = undefined;
    return c;
  }
}

function selectionKey({ selection }: EditorContext): string {
  return selection ? `${selection.lines}:${selection.text}` : '';
}

/** What the user reads for so many lines. */
export const linesSelected = (count: number): string => (count === 1 ? '1 line selected' : `${count} lines selected`);
