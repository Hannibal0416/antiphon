import * as path from 'node:path';
import * as vscode from 'vscode';
import { host } from '@antiphon/core/host';
import type { EditorContext } from '@antiphon/core/editor/editorNote';
import type { EditorShare } from '@antiphon/core/editor/share';

/** What VS Code calls the tabs of chats in the editor area. */
export const CHAT_TAB = 'antiphon.chat';

/** 1-based inclusive lines of a selection. One that ends at the start of a line doesn't include that line. */
export function selectedLines(s: vscode.Selection): [number, number] {
  const end = s.end.character === 0 && s.end.line > s.start.line ? s.end.line : s.end.line + 1;
  return [s.start.line + 1, end];
}

/** Follows the active editor and reports what would be shared with the next message. */
export class VSCodeEditor implements EditorShare, vscode.Disposable {
  private readonly subs: vscode.Disposable[] = [];
  private dismissed: { file: string; selection: string } | undefined;
  private timer: NodeJS.Timeout | undefined;
  /** The last one the user was in: VS Code reports none while a chat has the focus. */
  private lastEditor = vscode.window.activeTextEditor;

  constructor(private readonly onChange: (c: EditorContext | undefined) => void) {
    const soon = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.refresh(), 100);
    };
    this.subs.push(
      vscode.window.onDidChangeActiveTextEditor((e) => {
        if (e) this.lastEditor = e;
        soon();
      }),
      vscode.window.onDidChangeTextEditorSelection(soon),
      vscode.window.tabGroups.onDidChangeTabs(soon),
      vscode.window.tabGroups.onDidChangeTabGroups(soon),
    );
  }

  static get enabled(): boolean {
    return host().settings('antiphon').get('shareEditor', true);
  }

  refresh(): void {
    this.onChange(this.current);
  }

  /** Hide the chip until the user opens another file or selects something else. */
  dismiss(): void {
    const c = this.read();
    this.dismissed = c && { file: c.file, selection: selectionKey(c) };
    this.refresh();
  }

  get current(): EditorContext | undefined {
    if (!VSCodeEditor.enabled) return undefined;
    const c = this.read();
    if (!c || !this.dismissed) return c;
    const key = selectionKey(c);
    if (c.file === this.dismissed.file && (key === '' || key === this.dismissed.selection)) return undefined;
    this.dismissed = undefined;
    return c;
  }

  async file(): Promise<{ path: string; lines?: [number, number] } | undefined> {
    const editor = this.lastEditor;
    if (!editor || editor.document.uri.scheme !== 'file') return undefined;
    // The agent reads the file from disk, so unsaved changes would be missing.
    if (editor.document.isDirty) await editor.document.save();
    const { selection } = editor;
    return { path: editor.document.uri.fsPath, lines: selection.isEmpty ? undefined : selectedLines(selection) };
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const s of this.subs) s.dispose();
  }

  /** The editor the user was in before the chat, if it can still be seen next to it. */
  private besideChat(): vscode.TextEditor | undefined {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (!(input instanceof vscode.TabInputWebview) || !input.viewType.endsWith(CHAT_TAB)) return undefined;
    return vscode.window.visibleTextEditors.find((e) => e === this.lastEditor);
  }

  private read(): EditorContext | undefined {
    const editor = vscode.window.activeTextEditor ?? this.besideChat();
    if (!editor) {
      // Images, PDFs and notebooks aren't text editors, but their tab knows the file.
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      const uri = input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputNotebook ? input.uri : undefined;
      return uri?.scheme === 'file' ? { label: path.basename(uri.fsPath), file: uri.fsPath, unsaved: false } : undefined;
    }
    const { document, selection } = editor;
    const { uri } = document;
    // Leaves out output channels, git's old versions of files and the like.
    if (uri.scheme !== 'file' && uri.scheme !== 'untitled') return undefined;
    const file = uri.scheme === 'file' ? uri.fsPath : `${path.basename(uri.path)} (never saved)`;
    if (!selection.isEmpty) {
      const [from, to] = selectedLines(selection);
      const count = to - from + 1;
      return {
        label: count === 1 ? '1 line selected' : `${count} lines selected`,
        file,
        unsaved: document.isDirty,
        selection: { from, to, text: document.getText(selection) },
      };
    }
    if (uri.scheme === 'untitled') return undefined; // nothing Claude could open
    return { label: path.basename(file), file, unsaved: document.isDirty };
  }
}

function selectionKey(c: EditorContext): string {
  return c.selection ? `${c.selection.from}-${c.selection.to}:${c.selection.text}` : '';
}
