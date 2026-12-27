import * as fs from 'node:fs';
import * as vscode from 'vscode';
import type { DiffReview } from './diffReview';
import { readText } from '@antiphon/core/editor/edits';

/** The files that were edited in one conversation. */
export class ChangedFiles {
  /** Each file as it was before the agent first edited it. Null = it didn't exist. */
  private readonly before = new Map<string, string | null>();

  constructor(private readonly review: Pick<DiffReview, 'keepOriginal'>) {}

  /** The agent edited a file; `original` is what it held just before. */
  edited(file: string, original: string | null): number {
    if (!this.before.has(file)) this.before.set(file, original);
    return this.count;
  }

  get count(): number {
    return this.files().length;
  }

  forget(): void {
    this.before.clear();
  }

  private files(): string[] {
    return [...this.before].filter(([file, text]) => readText(file) !== text).map(([file]) => file);
  }

  /** All of them, compared with how they were before the conversation. */
  async show(agent = 'Claude'): Promise<void> {
    const files = this.files();
    if (!files.length) {
      void vscode.window.showInformationMessage(`${agent} has not changed any files with its edit tools in this conversation.`);
      return;
    }
    const stamp = `changes-${Date.now()}`;
    const rows = files.map((file) => {
      const now = vscode.Uri.file(file);
      const text = this.before.get(file);
      if (typeof text !== 'string') return [now, undefined, now];
      return [now, this.review.keepOriginal(file, stamp, text), fs.existsSync(file) ? now : undefined];
    });
    await vscode.commands.executeCommand('vscode.changes', `${agent}'s changes in this conversation`, rows);
  }
}
