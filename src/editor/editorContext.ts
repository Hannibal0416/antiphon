import * as path from 'node:path';
import * as vscode from 'vscode';

/** What the user is looking at in the editor. */
export interface EditorContext {
  /** Shown on the chip: the file name, or "3 lines selected". */
  label: string;
  /** Full path, or the title of an unsaved file. */
  file: string;
  unsaved: boolean;
  selection?: { from: number; to: number; text: string };
}

/** What VS Code calls the tabs of chats in the editor area. */
export const CHAT_TAB = 'antiphon.chat';

const MAX_SELECTION = 20_000;

/** 1-based inclusive lines of a selection. One that ends at the start of a line doesn't include that line. */
export function selectedLines(s: vscode.Selection): [number, number] {
  const end = s.end.character === 0 && s.end.line > s.start.line ? s.end.line : s.end.line + 1;
  return [s.start.line + 1, end];
}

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
    /<(ide_opened_file|ide_selection|shared_screen|files_rewound|agent_team|user_assistants|antiphon_tools|create_request|voice_conversation|permission_mode)>[\s\S]*?<\/\1>\s*/g,
    '',
  );
}

/** Follows the active editor and reports what would be shared with the next message. */
export class EditorShare implements vscode.Disposable {
  private readonly subs: vscode.Disposable[] = [];
  private dismissed: { file: string; selection: string } | undefined;
  private timer: NodeJS.Timeout | undefined;
  /** VS Code reports none while a chat in the editor area has the focus. */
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
    return vscode.workspace.getConfiguration('antiphon').get('shareEditor', true);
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
    if (!EditorShare.enabled) return undefined;
    const c = this.read();
    if (!c || !this.dismissed) return c;
    const key = selectionKey(c);
    if (c.file === this.dismissed.file && (key === '' || key === this.dismissed.selection)) return undefined;
    this.dismissed = undefined;
    return c;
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
