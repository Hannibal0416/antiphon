import * as vscode from 'vscode';
import { overlayTexts } from '@antiphon/core/commands/commentOnScreen';
import { Unsent } from '@antiphon/core/commands/unsent';
import { host, setHost } from '@antiphon/core/host';
import { tr } from '@antiphon/core/i18n';
import { Eyes } from '@antiphon/core/screen/far/eyes';
import { FarKeys } from '@antiphon/core/screen/far/keys';
import { ASK, TELL, type FarEvent, type FarQuestion } from '@antiphon/core/screen/far/messages';
import { LastUsed } from '@antiphon/core/window/lastUsed';
import { errMessage } from '@antiphon/core/util';
import { vscodeHost } from '../vscodeHost';

/** Shorter than another window waits for this one, see `wishAt`. */
const PRESS_MS = 2000;
/** So long the note about a picture stays. */
const NOTE_MS = 6000;

/** Its only button. */
const STOP = 'antiphon-screen.stop';

/** Set while this one runs, and ends what is on the screen. */
let close: (() => void) | undefined;

export function deactivate(): void {
  close?.();
}

/** Passes a press of the shortcut on. Fails if Antiphon doesn't answer at once: a screen that freezes a minute later is of no use. */
async function pressed(eyes: Eyes): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Antiphon asks for the overlay before it answers. So until the answer, it is this press that asks.
      eyes.isLate = true;
      reject(new Error('Antiphon does not answer on the other computer'));
    }, PRESS_MS);
  });
  const answer = vscode.commands.executeCommand('antiphon.commentOnScreen');
  answer.then(
    () => (eyes.isLate = false),
    () => (eyes.isLate = false),
  );
  await Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/**
 * Antiphon Screen, an extension of its own. VS Code runs it on the user's Mac, also when the window is connected to another
 * computer, where Antiphon runs. It is Antiphon's eyes there; see libs/core/src/screen/far/messages.ts.
 */
export function activate(context: vscode.ExtensionContext): void {
  // In a window of this Mac, Antiphon does all of it itself.
  if (!vscode.env.remoteName) return;
  setHost(vscodeHost(context.secrets));
  const output = vscode.window.createOutputChannel('Antiphon Screen');
  const debug = (text: string) => output.appendLine(text);
  const tell = (event: FarEvent) => vscode.commands.executeCommand(TELL, event);
  const used = new LastUsed(() => vscode.window.state);
  let keys: FarKeys | undefined;
  const begun = () => {
    keys ??= new FarKeys({
      app: vscode.env.appName,
      // The setting of Antiphon over there. VS Code knows the settings of both sides.
      keys: () => host().settings('antiphon').get('commentShortcut', ''),
      usedAt: () => used.time,
      comment: () => pressed(eyes),
      problem: (text) => void host().tell('warning', text),
      debug,
    });
  };
  // Antiphon has a sign of its own over there. This one says it also if that computer doesn't.
  const sign = vscode.window.createStatusBarItem('sharing', vscode.StatusBarAlignment.Right, 102);
  sign.command = STOP;
  // VS Code keeps this on the Mac, so what couldn't be said while it closed is offered the next time.
  const unsent = new Unsent({
    recall: <T>(key: string) => context.workspaceState.get<T>(key),
    remember: (key, value) => void context.workspaceState.update(key, value),
  });
  let isClosing = false;
  const eyes = new Eyes({
    tell,
    isInFront: () => vscode.window.state.focused,
    texts: overlayTexts,
    begun,
    sees: (labels) => {
      sign.text = `$(broadcast) ${tr('The other computer sees your screen')}`;
      sign.tooltip = tr('It sees: {0}. Click to stop.', labels.join(', '));
      if (labels.length) sign.show();
      else sign.hide();
    },
    pictured: () => void vscode.window.setStatusBarMessage(`$(device-camera) ${tr('The other computer got a picture of this window')}`, NOTE_MS),
    lost: (text) => {
      unsent.keep(text);
      // Nobody answers a notice of a closing window, and it must not count as seen.
      if (!isClosing) void unsent.offer(tr('Antiphon on the other computer stopped or did not answer, so your comments may not have arrived.'));
    },
    debug,
  });
  context.subscriptions.push(
    output,
    sign,
    vscode.commands.registerCommand(STOP, () => {
      eyes.stopSharing();
      // So that the chat says it too.
      vscode.commands.executeCommand('antiphon.stopSharing').then(undefined, (err: unknown) => debug(errMessage(err)));
    }),
    vscode.commands.registerCommand(ASK, (question: FarQuestion) => eyes.ask(question)),
    vscode.window.onDidChangeWindowState(() => {
      if (used.changed()) keys?.used();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('antiphon.commentShortcut') && keys?.refresh()),
    eyes,
    { dispose: () => keys?.dispose() },
  );
  close = () => {
    isClosing = true;
    eyes.dispose();
  };
  void unsent.offer(tr('Antiphon was closed before your comments were sent.'));
  // Antiphon may have been there first, as when this one was just installed. If not, it says hello itself.
  tell({ event: 'here' }).then(undefined, () => {});
}
