import * as vscode from 'vscode';
import { readConfig } from '@antiphon/core/config';
import type { Conversation } from '@antiphon/core/conversation';
import { errMessage } from '@antiphon/core/util';

interface ModelItem extends vscode.QuickPickItem {
  value: string;
}

export async function chooseModel(c: Conversation): Promise<void> {
  const current = readConfig().model;
  const models = await vscode.window
    .withProgress({ location: vscode.ProgressLocation.Window, title: 'Antiphon: loading models…' }, () => c.listModels())
    .then(
      (list) => list,
      (err: unknown) => {
        void vscode.window.showErrorMessage(`Couldn't load the model list: ${errMessage(err)}`);
        return undefined;
      },
    );
  if (!models) return;

  const items: ModelItem[] = models.map((m) => ({
    label: m.label,
    description: `${m.value || 'default'}${m.value === current ? '  (current)' : ''}`,
    detail: m.description,
    value: m.value,
  }));
  if (!items.some((i) => i.value === '')) {
    items.unshift({ label: 'Default', description: current === '' ? '(current)' : '', detail: "Claude Code's default model", value: '' });
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Antiphon: choose a model',
    placeHolder: 'Switches right away and keeps the conversation. You can also say "switch to Sonnet".',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) return;
  try {
    await c.setModel(picked.value, picked.label);
  } catch (err) {
    void vscode.window.showErrorMessage(`Couldn't switch model: ${errMessage(err)}`);
  }
}
