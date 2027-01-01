import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readConfig, toolEnv } from '../config';
import { appName, host } from '../host';

const MICROPHONE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';
const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin';

function hasCommand(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(cmd, args, { env: toolEnv() }, (err) => {
      resolve(!(err && (err as NodeJS.ErrnoException).code === 'ENOENT'));
    });
  });
}

/** Checks for everything a conversation needs in which the user talks, and offers to install what is missing. */
export async function checkPrerequisites(): Promise<boolean> {
  // A mistyped folder would otherwise be created empty and look like a signed-out account.
  const { configDir } = readConfig();
  if (configDir && !fs.existsSync(configDir)) {
    void host().tell('error', `Antiphon: the folder in antiphon.configDir doesn't exist: ${configDir}`);
    return false;
  }
  const { farVoice } = host();
  return farVoice ? farVoice.ready() : canTalk();
}

/** What the microphone and the voice of this computer need. */
export async function canTalk(): Promise<boolean> {
  if (process.platform !== 'darwin' || !host().app.has.voice) {
    const why = host().farScreen ? `Antiphon runs on the computer that this ${appName()} window is connected to, and your microphone is on yours.` : 'Talking needs a Mac.';
    void host().tell('error', `${why} Write to your agent instead.`);
    return false;
  }
  const missing: string[] = [];
  if (!(await hasCommand('rec', ['--version']))) missing.push('sox');
  if (!(await hasCommand('whisper-cli', ['--help']))) missing.push('whisper-cpp');
  if (missing.length) {
    const cmd = `brew install ${missing.join(' ')}`;
    const pick = await host().tell('error', `Antiphon needs ${missing.join(' and ')}. Install with: ${cmd}`, 'Run in Terminal');
    if (pick) host().typeInTerminal('Antiphon setup', cmd);
    return false;
  }

  const model = readConfig().whisperModel;
  if (!fs.existsSync(model)) {
    const pick = await host().tell('warning', `The Whisper speech model isn't downloaded yet (${model}, about 142 MB).`, 'Download');
    if (pick !== 'Download' || !(await downloadModel(model))) return false;
  }
  return mayListen();
}

/** Without it, a recording has no sound in it, and nothing says why. */
async function mayListen(): Promise<boolean> {
  const { app } = host();
  if (!app.mayListen || (await app.mayListen())) return true;
  const settings = 'Open System Settings';
  const text = `macOS doesn't let ${appName()} use the microphone. Turn it on under Privacy & Security, Microphone, and start again.`;
  if ((await host().tell('error', text, settings)) === settings) void host().openOutside(MICROPHONE);
  return false;
}

function downloadModel(dest: string): PromiseLike<boolean> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  return host().progress(
    'Downloading Whisper model…',
    (stop) =>
      new Promise<boolean>((resolve) => {
        const curl = spawn('curl', ['-fsSL', '-o', tmp, MODEL_URL], { env: toolEnv() });
        stop.addEventListener('abort', () => curl.kill());
        curl.on('close', (code) => {
          if (code === 0) {
            fs.renameSync(tmp, dest);
            resolve(true);
          } else {
            fs.rmSync(tmp, { force: true });
            if (!stop.aborted) {
              void host().tell('error', `Model download failed (curl exit ${code}).`);
            }
            resolve(false);
          }
        });
      }),
    { canStop: true },
  );
}
