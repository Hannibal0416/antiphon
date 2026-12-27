import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Conversation } from '@antiphon/core/conversation';
import { restore, rewindCode, snapshot } from '@antiphon/core/editor/rewind';
import { sleep, workspace, type Check } from '.';

export async function rewindTests(check: Check): Promise<void> {
  const file = path.join(workspace, 'r.txt');
  const added = path.join(workspace, 'sub', 'new.txt');
  const read = (f: string) => fs.readFileSync(f, 'utf8');
  const reset = () => {
    fs.mkdirSync(path.dirname(added), { recursive: true });
    fs.writeFileSync(file, 'by hand');
    fs.writeFileSync(added, 'made');
  };

  // Answers for the dialogs that rewinding shows.
  let confirm: string | undefined;
  let afterwards: string | undefined;
  let question = '';
  const answer = (name: string, value: unknown) => Object.defineProperty(vscode.window, name, { configurable: true, value });
  answer('showWarningMessage', async (m: string, o?: vscode.MessageOptions) => ((question = `${m}|${o?.detail ?? ''}`), confirm));
  answer('showInformationMessage', async (m: string) => (m.startsWith('Code rewound') ? afterwards : undefined));

  let rewinds = 0;
  const told: string[] = [];
  const conversation = {
    busy: false,
    workingDir: workspace,
    rewindFiles: async (_id: string, dryRun: boolean) => {
      if (dryRun) return { canRewind: true, filesChanged: [file, added] };
      rewinds++;
      fs.writeFileSync(file, 'old');
      fs.rmSync(added);
      return { canRewind: true };
    },
    filesRewound: () => told.push('rewound'),
    rewindUndone: () => told.push('undone'),
  } as unknown as Conversation;
  const rewind = (c = conversation) => rewindCode(c, 'x', () => {});

  reset();
  check((await rewind()) === false && rewinds === 0, 'rewind: cancelling changes nothing');
  check(/r\.txt/.test(question) && /new\.txt/.test(question) && /Your own changes/.test(question), 'rewind: lists the files first', question);

  confirm = 'Rewind code';
  check((await rewind()) === true && read(file) === 'old', 'rewind: works');
  await sleep(50);

  reset();
  afterwards = 'Undo';
  const doc = await vscode.workspace.openTextDocument(file);
  await sleep(300);
  const typing = new vscode.WorkspaceEdit();
  typing.insert(doc.uri, new vscode.Position(0, 0), 'unsaved ');
  await vscode.workspace.applyEdit(typing);
  await rewind();
  await sleep(300);
  check(read(file) === 'unsaved by hand' && read(added) === 'made', 'rewind: undo brings back unsaved text and deleted files', read(file));
  check(told.at(-1) === 'undone', 'rewind: undo is reported');

  const before = snapshot([file, added]);
  fs.writeFileSync(file, '1');
  fs.writeFileSync(added, '2');
  const after = snapshot([file, added]);
  fs.writeFileSync(file, 'newer');
  check(restore(before, after).join() === file && read(file) === 'newer' && read(added) === 'made', 'rewind: undo leaves newer edits alone');

  // oxlint-disable-next-line typescript/no-misused-spread -- only its fields are needed
  const none = { ...conversation, agent: { leads: { claudeTools: true } }, rewindFiles: async () => ({ canRewind: false, error: 'x' }) } as unknown as Conversation;
  check((await rewind(none)) === false, 'rewind: nothing saved for that message');
}
