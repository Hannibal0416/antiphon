import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Conversation } from '@antiphon/core/conversation';

/** File contents at one moment; null = no such file. */
export type Snapshot = Map<string, Buffer | null>;

export function snapshot(files: Iterable<string>): Snapshot {
  const shot: Snapshot = new Map();
  for (const f of files) {
    try {
      shot.set(f, fs.readFileSync(f));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      shot.set(f, null);
    }
  }
  return shot;
}

/** Puts files back, except those that no longer match `expected`; returns the ones left alone. */
export function restore(to: Snapshot, expected: Snapshot): string[] {
  const now = snapshot(to.keys());
  const same = (a: Buffer | null | undefined, b: Buffer | null | undefined) => (a && b ? a.equals(b) : a === b);
  const skipped: string[] = [];
  for (const [file, data] of to) {
    if (!same(now.get(file), expected.get(file))) {
      skipped.push(file);
    } else if (data) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
    } else {
      fs.rmSync(file, { force: true });
    }
  }
  return skipped;
}

const names = (files: string[], cwd: string) => {
  const shown = files.slice(0, 15).map((f) => (f.startsWith(cwd + path.sep) ? path.relative(cwd, f) : f));
  return shown.concat(files.length > 15 ? [`and ${files.length - 15} more`] : []).join('\n');
};

/**
 * Puts the files the agent edited back to how they were before a message, after
 * asking. Resolves with false if nothing was rewound.
 */
export async function rewindCode(c: Conversation, messageId: string, changed: () => void): Promise<boolean> {
  const preview = await c.rewindFiles(messageId, true);
  if (!preview.canRewind) {
    void vscode.window.showInformationMessage(
      `There is no saved state of your files for that message, so the code can't be rewound to it. ${c.agent.leads.claudeTools ? '' : 'It is only kept for messages that were sent from Antiphon, for a month.'}`.trim(),
    );
    return false;
  }
  const files = preview.filesChanged ?? [];
  const left = (n = 0) => (n ? ` ${n} could not be restored and ${n === 1 ? 'stays as it is' : 'stay as they are'}.` : '');
  if (!files.length) {
    void vscode.window.showInformationMessage(preview.skippedLinks ? `Nothing was rewound.${left(preview.skippedLinks)}` : 'Your files are already as they were before that message.');
    return true;
  }
  const go = 'Rewind code';
  const answer = await vscode.window.showWarningMessage(
    `Put ${files.length === 1 ? 'this file' : `these ${files.length} files`} back to how ${files.length === 1 ? 'it was' : 'they were'} before that message?`,
    {
      modal: true,
      detail: `${names(files, c.workingDir)}\n\nYour own changes to them since then are undone too. Files changed only by commands stay as they are.${left(preview.skippedLinks)}`,
    },
    go,
  );
  if (answer !== go) return false;
  if (c.busy) throw new Error(`${c.agent.name} started working again. Try again when it has finished.`);

  // Unsaved changes become part of what Undo brings back.
  for (const d of vscode.workspace.textDocuments) if (d.isDirty && files.includes(d.uri.fsPath)) await d.save();
  const before = snapshot(files);
  const result = await c.rewindFiles(messageId, false);
  if (!result.canRewind) throw new Error(result.error ?? 'The files could not be rewound.');
  const after = snapshot(files);
  c.filesRewound(files);
  changed();

  void vscode.window
    .showInformationMessage(`Code rewound (${files.length} ${files.length === 1 ? 'file' : 'files'}).${left(result.skippedLinks)}`, 'Undo')
    .then((pick) => {
      if (pick !== 'Undo') return;
      const others = restore(before, after);
      c.rewindUndone(files);
      changed();
      if (others.length) void vscode.window.showWarningMessage(`Not restored, because they changed after the rewind: ${others.join(', ')}`);
      else void vscode.window.showInformationMessage('Your files are back to how they were before the rewind.');
    })
    .then(undefined, (err: unknown) => vscode.window.showErrorMessage(`Couldn't undo the rewind: ${err instanceof Error ? err.message : err}`));
  return true;
}
