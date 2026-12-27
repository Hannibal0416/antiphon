import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

/** The extension was called Claude Voice until December 2026. What it kept under that name is taken over from here. */
const OLD = 'claude-voice';
const NEW = 'antiphon';
const OLD_SETTINGS = 'claudeVoice';
/** VS Code keeps the data of an extension by its ID, which also changes with the publisher. The latest comes first, because what is there is not replaced. */
const OLD_IDS = [`local.${NEW}`, `local.${OLD}`];
const DONE = 'oldNameTakenOver';

export async function takeOver(context: vscode.ExtensionContext, log: (text: string) => void): Promise<void> {
  const attempt = async (what: string, work: () => unknown) => {
    try {
      await work();
      return true;
    } catch (err) {
      log(`Could not take over ${what} from Claude Voice: ${(err as Error).message}`);
      return false;
    }
  };
  // Every project has its own, so this is looked for each time.
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (folder && vscode.workspace.isTrusted) await attempt('the assistants and the board', () => moveProjectFiles(folder));
  if (context.globalState.get(DONE)) return;
  const done = [
    await attempt('the settings', () => copySettings(Object.keys(settingsOf(context.extension.packageJSON)))),
    await attempt('the runs and the inbox', () => copyStorage(context.globalStorageUri.fsPath)),
    await attempt('the speech model', () => copyCache(os.homedir())),
  ];
  if (done.every(Boolean)) await context.globalState.update(DONE, true);
}

const settingsOf = (manifest: { contributes: { configuration: { properties: object } } }) => manifest.contributes.configuration.properties;

/** Only the user's own: a project must not be able to set through the old name what it can't set through the new one. */
async function copySettings(names: string[]): Promise<void> {
  const now = vscode.workspace.getConfiguration(NEW);
  const before = vscode.workspace.getConfiguration(OLD_SETTINGS);
  for (const name of names.map((n) => n.slice(NEW.length + 1))) {
    const old = before.inspect(name)?.globalValue;
    if (old === undefined || now.inspect(name)?.globalValue !== undefined) continue;
    const value = typeof old === 'string' ? old.replace(`/.cache/${OLD}/`, `/.cache/${NEW}/`) : old;
    await now.update(name, value, vscode.ConfigurationTarget.Global);
  }
}

/** Copied, so that the old version still works. */
export function copyStorage(dir: string): void {
  for (const id of OLD_IDS) {
    const old = path.join(path.dirname(dir), id);
    if (id === path.basename(dir)) continue;
    for (const kind of ['runs', 'inbox']) copyWhole(path.join(old, kind), path.join(dir, kind));
  }
}

export function copyCache(home: string): void {
  const [old, now] = [OLD, NEW].map((name) => path.join(home, '.cache', name));
  if (!fs.existsSync(old)) return;
  for (const name of fs.readdirSync(old)) copyWhole(path.join(old, name), path.join(now, name));
}

/** Never over something that is there, and never half. */
function copyWhole(from: string, to: string): void {
  if (!fs.existsSync(from) || fs.existsSync(to)) return;
  const part = `${to}.${process.pid}.part`;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    // On a Mac this takes no time and no space, also for the speech model.
    fs.cpSync(from, part, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
    fs.renameSync(part, to);
  } finally {
    fs.rmSync(part, { recursive: true, force: true });
  }
}

/** Moved, because two would soon differ. What is there under the new name stays as it is. */
export function moveProjectFiles(folder: string): void {
  const [old, now] = [OLD, NEW].map((name) => path.join(folder, '.agents', name));
  const isFolder = (dir: string) => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory();
  // Through a link it could lead out of the project.
  if (!isFolder(path.dirname(old)) || !isFolder(old) || (fs.lstatSync(now, { throwIfNoEntry: false }) && !isFolder(now))) return;
  fs.mkdirSync(now, { recursive: true });
  for (const name of fs.readdirSync(old)) if (!fs.existsSync(path.join(now, name))) fs.renameSync(path.join(old, name), path.join(now, name));
  if (!fs.readdirSync(old).length) fs.rmdirSync(old);
}
