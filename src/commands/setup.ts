import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { readConfig, toolEnv } from '../config';

const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin';

function hasCommand(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(cmd, args, { env: toolEnv() }, (err) => {
      resolve(!(err && (err as NodeJS.ErrnoException).code === 'ENOENT'));
    });
  });
}

/** Checks for everything talking needs, and offers to install what is missing. */
export async function checkPrerequisites(): Promise<boolean> {
  // A mistyped folder would otherwise be created empty and look like a signed-out account.
  const { configDir } = readConfig();
  if (configDir && !fs.existsSync(configDir)) {
    void vscode.window.showErrorMessage(`Antiphon: the folder in antiphon.configDir doesn't exist: ${configDir}`);
    return false;
  }
  if (process.platform !== 'darwin') {
    void vscode.window.showErrorMessage('Antiphon currently supports macOS only (it uses `say` for speech).');
    return false;
  }
  const missing: string[] = [];
  if (!(await hasCommand('rec', ['--version']))) missing.push('sox');
  if (!(await hasCommand('whisper-cli', ['--help']))) missing.push('whisper-cpp');
  if (missing.length) {
    const cmd = `brew install ${missing.join(' ')}`;
    const pick = await vscode.window.showErrorMessage(
      `Antiphon needs ${missing.join(' and ')}. Install with: ${cmd}`,
      'Run in Terminal',
    );
    if (pick) {
      const term = vscode.window.createTerminal('Antiphon setup');
      term.show();
      term.sendText(cmd);
    }
    return false;
  }

  const model = readConfig().whisperModel;
  if (!fs.existsSync(model)) {
    const pick = await vscode.window.showWarningMessage(
      `The Whisper speech model isn't downloaded yet (${model}, about 142 MB).`,
      'Download',
    );
    if (pick !== 'Download') return false;
    return downloadModel(model);
  }
  return true;
}

function downloadModel(dest: string): Thenable<boolean> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Downloading Whisper model…', cancellable: true },
    (_progress, token) =>
      new Promise<boolean>((resolve) => {
        const curl = spawn('curl', ['-fsSL', '-o', tmp, MODEL_URL], { env: toolEnv() });
        token.onCancellationRequested(() => curl.kill());
        curl.on('close', (code) => {
          if (code === 0) {
            fs.renameSync(tmp, dest);
            resolve(true);
          } else {
            fs.rmSync(tmp, { force: true });
            if (!token.isCancellationRequested) {
              void vscode.window.showErrorMessage(`Model download failed (curl exit ${code}).`);
            }
            resolve(false);
          }
        });
      }),
  );
}
