import { ChangedFiles } from '@antiphon/core/editor/changedFiles';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { DiffReview } from '../../apps/vscode/src/editor/diffReview';
import { setHost } from '@antiphon/core/host';
import { vscodeHost } from '../../apps/vscode/src/vscodeHost';
import { antiphon, noSecrets, sleep, workspace, type Check } from '.';

const allTabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs);
const diffs = () => allTabs().filter((t) => t.input instanceof vscode.TabInputTextDiff);
const rightSide = () => vscode.workspace.openTextDocument((diffs()[0].input as vscode.TabInputTextDiff).modified);

export async function diffReviewTests(check: Check): Promise<void> {
  const file = path.join(workspace, 'a.ts');
  fs.writeFileSync(file, 'const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n');
  const input = { file_path: file, content: 'const a = 10;\nconst b = 2;\nconst c = 3;\nconst d = 40;\n' };
  const { review } = (await antiphon().activate()) as { review: DiffReview };

  check(review.open(1, 'Write', input, '/'), 'diff: opens');
  await sleep(1500);
  check(diffs().length === 1, 'diff: has a tab');
  check(review.activeId() === 1, 'diff: knows which request is shown');
  check((await rightSide()).languageId === 'typescript', 'diff: keeps the language');
  let result = review.finish(1);
  await sleep(500);
  check(!result.input && !result.empty, 'diff: untouched');
  check(diffs().length === 0, 'diff: closes after the answer');

  review.open(2, 'Write', input, '/');
  await sleep(1000);
  const doc = await rightSide();
  const undoOne = new vscode.WorkspaceEdit();
  undoOne.replace(doc.uri, doc.lineAt(3).range, 'const d = 4;');
  await vscode.workspace.applyEdit(undoOne);
  result = review.finish(2);
  await sleep(1000);
  const want = 'const a = 10;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n';
  check(result.input?.content === want, 'diff: one change undone', JSON.stringify(result));
  check(diffs().length === 0, 'diff: an edited one closes without asking to save');

  review.open(3, 'Write', input, '/');
  review.finish(3);
  await sleep(1500);
  check(diffs().length === 0, 'diff: answered while still opening');

  review.open(4, 'Write', input, '/');
  await sleep(800);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await review.show(4);
  await sleep(500);
  check(diffs().length === 1, 'diff: can be shown again');
  review.finish(4);
  await sleep(500);

  setHost(vscodeHost(noSecrets, () => review));
  const changes = new ChangedFiles();
  check(changes.edited(file, fs.readFileSync(file, 'utf8')) === 0, 'changes: none yet');
  fs.writeFileSync(file, input.content);
  check(changes.edited(file, 'later') === 1, 'changes: a file counts once');
  const added = path.join(workspace, 'new.ts');
  fs.writeFileSync(added, 'x');
  check(changes.edited(added, null) === 2, 'changes: a new file counts');
  await changes.show();
  await sleep(1500);
  check(
    allTabs().some((t) => t.label.includes("Claude's changes")),
    'changes: shown together',
  );
}
