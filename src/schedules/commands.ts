import * as vscode from 'vscode';
import { errMessage } from '../util';
import { DAY_NAMES, type What, type When } from './api';
import { summaryOf, type Scheduler } from './scheduler';
import { timeOf } from './times';

/**
 * Lists the schedules of the project, with what came of each last time, and makes, changes, pauses, runs and deletes
 * them. Making and changing them stays in VS Code: the remote chat can only list them and start one now.
 */
export async function manageSchedules(s: Scheduler, o: { enabled(): boolean; turnOn(): Thenable<void>; workflows(): string[]; assistants(): string[] }): Promise<void> {
  if (!o.enabled()) {
    const on = 'Turn It On';
    if ((await vscode.window.showInformationMessage('The scheduler is off. Once on, a schedule starts a workflow or asks an assistant at set times while VS Code is open. Each run uses your limits.', on)) !== on) return;
    await o.turnOn();
  }
  const NEW = '$new';
  const picked = await vscode.window.showQuickPick(
    [{ label: '$(add) New schedule…', id: NEW }, ...s.list().map((x) => ({ label: x.name, description: summaryOf(x), detail: s.ran(x.id).result, id: x.id }))],
    { title: 'Schedules of this project' },
  );
  if (!picked) return;
  try {
    if (picked.id === NEW) return void (await makeSchedule(s, o));
    const x = s.list().find((y) => y.id === picked.id)!;
    const act = await vscode.window.showQuickPick(['Run now', x.on ? 'Pause' : 'Turn on', x.toRemote ? 'Stop posting to the remote chat' : 'Also post to the remote chat', 'Delete'], { title: x.name });
    if (act === 'Run now') void vscode.window.showInformationMessage((await s.runNow(x.id)).split('\n')[0]);
    else if (act === 'Pause' || act === 'Turn on') s.save({ ...x, on: act === 'Turn on' });
    else if (act?.endsWith('remote chat')) s.save({ ...x, toRemote: !x.toRemote });
    else if (act === 'Delete' && (await vscode.window.showWarningMessage(`Delete the schedule ${x.name}?`, { modal: true }, 'Delete')) === 'Delete') s.delete(x.id);
  } catch (err) {
    void vscode.window.showErrorMessage(`Could not change the schedule: ${errMessage(err)}`);
  }
}

async function makeSchedule(s: Scheduler, o: { workflows(): string[]; assistants(): string[] }): Promise<void> {
  const kind = await vscode.window.showQuickPick([{ label: 'Start a workflow', id: 'workflow' }, { label: 'Ask an assistant', id: 'assistant' }], { title: 'What should it do?' });
  if (!kind) return;
  let what: What;
  if (kind.id === 'workflow') {
    const workflow = await vscode.window.showQuickPick(o.workflows(), { title: 'Which workflow? It works in the background, in a copy of the project of its own.' });
    const request = workflow && (await vscode.window.showInputBox({ title: `What should /${workflow} work on each time?`, ignoreFocusOut: true }));
    if (!workflow || !request?.trim()) return;
    what = { kind: 'workflow', workflow, request };
  } else {
    const name = await vscode.window.showQuickPick(o.assistants(), { title: 'Which assistant?' });
    const question = name && (await vscode.window.showInputBox({ title: `What should ${name} be asked each time?`, ignoreFocusOut: true }));
    if (!name || !question?.trim()) return;
    what = { kind: 'assistant', name, question };
  }
  const when = await askWhen();
  if (!when) return;
  const name = await vscode.window.showInputBox({ title: 'A name for it, such as Morning report', ignoreFocusOut: true });
  if (!name?.trim()) return;
  const remote = await vscode.window.showQuickPick(['Only in VS Code', 'Also post to the remote chat'], { title: 'Where does the result go?' });
  const made = s.save({ name, when, what, toRemote: remote === 'Also post to the remote chat' });
  void vscode.window.showInformationMessage(`${made.name} ${summaryOf(made)}. At most ${made.cap} times a day.`);
}

async function askWhen(): Promise<When | undefined> {
  const kind = await vscode.window.showQuickPick([{ label: 'Every day', id: 'daily' }, { label: 'On some days of the week', id: 'weekdays' }, { label: 'Every few hours', id: 'hours' }], { title: 'When?' });
  if (!kind) return undefined;
  if (kind.id === 'hours') {
    const every = await vscode.window.showInputBox({ title: 'Every how many hours?', value: '4', validateInput: (v) => (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 168 ? undefined : '1 to 168') });
    return every ? { kind: 'hours', every: Number(every) } : undefined;
  }
  let days: number[] = [];
  if (kind.id === 'weekdays') {
    const picked = await vscode.window.showQuickPick(DAY_NAMES.map((label, i) => ({ label, i, picked: i >= 1 && i <= 5 })), { canPickMany: true, title: 'Which days?' });
    if (!picked?.length) return undefined;
    days = picked.map((p) => p.i);
  }
  const at = await vscode.window.showInputBox({ title: 'At what time? On this Mac’s clock, such as 08:30', value: '08:00', validateInput: (v) => (timeOf(v) ? undefined : 'Such as 08:30') });
  if (!at) return undefined;
  return kind.id === 'daily' ? { kind: 'daily', at: at.trim() } : { kind: 'weekdays', days, at: at.trim() };
}
