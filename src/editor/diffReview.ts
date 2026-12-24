import * as path from 'node:path';
import * as vscode from 'vscode';
import { editedInput, propose, type Proposal } from './edits';

const ORIGINAL = 'antiphon-original';
const PROPOSED = 'antiphon-proposed';

interface Review {
  toolName: string;
  input: Record<string, unknown>;
  proposal: Proposal;
  left: vscode.Uri;
  right: vscode.Uri;
}

/** What became of a proposed edit when the user answered. */
export interface ReviewResult {
  /** The edit as the user changed it, if they did. */
  input?: Record<string, unknown>;
  /** They undid every change. */
  empty?: boolean;
}

/**
 * Shows proposed edits as diffs. The right side can be edited, and VS Code's
 * own arrows between the two sides undo single changes; what is there when the
 * user accepts is what gets written.
 */
export class DiffReview implements vscode.FileSystemProvider, vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly reviews = new Map<number, Review>();
  private readonly proposed = new Map<string, Uint8Array>();
  private readonly originals = new Map<string, string>();
  private readonly subs: vscode.Disposable[];
  private readonly fileChanges = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.fileChanges.event;

  constructor() {
    this.subs = [
      vscode.workspace.registerFileSystemProvider(PROPOSED, this, { isCaseSensitive: true }),
      vscode.workspace.registerTextDocumentContentProvider(ORIGINAL, this),
      this.fileChanges,
    ];
    // Left over from before a window reload; their contents are gone.
    void closeTabs((uri) => uri.scheme === PROPOSED);
  }

  dispose(): void {
    for (const s of this.subs) s.dispose();
  }

  /** Opens the diff for a permission request. False if there is nothing to compare. */
  open(id: number, toolName: string, input: Record<string, unknown>, cwd: string): boolean {
    const proposal = propose(toolName, input, cwd);
    if (!proposal) return false;
    // The real path keeps the file's language and icon.
    const base = vscode.Uri.file(proposal.file).with({ query: String(id) });
    const review: Review = { toolName, input, proposal, left: base.with({ scheme: ORIGINAL }), right: base.with({ scheme: PROPOSED }) };
    this.originals.set(review.left.toString(), proposal.original ?? '');
    this.proposed.set(review.right.toString(), Buffer.from(proposal.proposed));
    this.reviews.set(id, review);
    void this.show(id);
    return true;
  }

  /** Brings the diff back if the user closed it. */
  async show(id: number): Promise<void> {
    const r = this.reviews.get(id);
    if (!r) return;
    const title = `${path.basename(r.proposal.file)} (${r.proposal.original === null ? 'new file, ' : ''}proposed by Claude)`;
    await vscode.commands.executeCommand('vscode.diff', r.left, r.right, title, { preview: false, preserveFocus: true });
    if (!this.reviews.has(id)) await this.close(r); // answered while it was opening
  }

  /** Call once the request is answered or dropped. Reads what the user left on the right, and closes the diff. */
  finish(id: number): ReviewResult {
    const r = this.reviews.get(id);
    if (!r) return {};
    this.reviews.delete(id);
    const key = r.right.toString();
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
    // A closed document was saved here first, if it was changed at all.
    const text = doc?.getText() ?? Buffer.from(this.proposed.get(key) ?? '').toString();
    void this.close(r);
    const input = editedInput(r.toolName, r.input, r.proposal, text);
    return input === 'none' ? { empty: true } : { input };
  }

  /** The request whose diff is in front. */
  activeId(): number | undefined {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (!(input instanceof vscode.TabInputTextDiff) || input.modified.scheme !== PROPOSED) return undefined;
    return Number(input.modified.query);
  }

  private async close(r: Review): Promise<void> {
    const key = r.right.toString();
    // Closing an unsaved document would ask whether to save it.
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
    if (doc?.isDirty) await doc.save();
    await closeTabs((uri) => uri.toString() === key);
    this.proposed.delete(key);
    this.originals.delete(r.left.toString());
  }

  /** Text to compare a file with, as the left side of a diff. */
  keepOriginal(file: string, version: string, text: string): vscode.Uri {
    const uri = vscode.Uri.file(file).with({ scheme: ORIGINAL, query: version });
    this.originals.set(uri.toString(), text);
    return uri;
  }

  // -------------------------------------------------------- virtual documents

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.originals.get(uri.toString()) ?? '';
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  stat(uri: vscode.Uri): vscode.FileStat {
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: this.readFile(uri).length };
  }

  readFile(uri: vscode.Uri): Uint8Array {
    const data = this.proposed.get(uri.toString());
    if (!data) throw vscode.FileSystemError.FileNotFound(uri);
    return data;
  }

  writeFile(uri: vscode.Uri, content: Uint8Array): void {
    this.readFile(uri); // only documents we opened
    this.proposed.set(uri.toString(), content);
  }

  readDirectory(): [string, vscode.FileType][] {
    return [];
  }
  createDirectory(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  delete(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  rename(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
}

async function closeTabs(match: (modified: vscode.Uri) => boolean): Promise<void> {
  const tabs = vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .filter((t) => t.input instanceof vscode.TabInputTextDiff && match(t.input.modified));
  if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
}
