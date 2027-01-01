import * as path from 'node:path';
import type { EditorContext } from '@antiphon/core/editor/editorNote';
import { linesSelected, OpenFile } from '@antiphon/core/editor/share';
import type { LooksAt } from '@antiphon/shared/desk/files';

/** The file that the user looks at next to a chat. It goes along with what they say there, with the lines they selected. */
export class FileInSight extends OpenFile {
  /** In each window. The last one is where the user opened or selected something last. */
  private readonly windows = new Map<string, LooksAt>();

  constructor(
    private readonly folder: string,
    changed: (c: EditorContext | undefined) => void,
  ) {
    super(changed);
  }

  /** Undefined: no file is seen in this window any more. */
  looks(window = '', at?: LooksAt): void {
    if (!this.windows.delete(window) && !at) return;
    if (at) this.windows.set(window, at);
    this.refresh();
  }

  private get now(): (LooksAt & { path: string }) | undefined {
    const at = [...this.windows.values()].at(-1);
    return at && { ...at, path: path.resolve(this.folder, at.file) };
  }

  protected read(): EditorContext | undefined {
    const { now } = this;
    if (!now) return undefined;
    const { path: file, selected } = now;
    const label = !selected ? path.basename(file) : selected.lines ? linesSelected(selected.lines[1] - selected.lines[0] + 1) : 'Selected text';
    return { label, file, unsaved: false, ...(selected && { selection: selected }) };
  }

  async file(): Promise<{ path: string; lines?: [number, number] } | undefined> {
    const { now } = this;
    return now && { path: now.path, ...(now.selected?.lines && { lines: now.selected.lines }) };
  }
}
