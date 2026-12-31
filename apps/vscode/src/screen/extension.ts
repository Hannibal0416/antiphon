import * as vscode from 'vscode';
import { giveBack } from '@antiphon/core/commands/commentOnScreen';
import { host, setHost } from '@antiphon/core/host';
import { tr } from '@antiphon/core/i18n';
import { Eyes } from '@antiphon/core/screen/far/eyes';
import { FarKeys } from '@antiphon/core/screen/far/keys';
import { ASK, TELL, type FarEvent, type FarQuestion } from '@antiphon/core/screen/far/messages';
import { LastUsed } from '@antiphon/core/window/lastUsed';
import { vscodeHost } from '../vscodeHost';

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
      comment: () => void vscode.commands.executeCommand('antiphon.commentOnScreen').then(undefined, (err: unknown) => debug(`Antiphon did not hear the shortcut: ${String(err)}`)),
      problem: (text) => void host().tell('warning', text),
      debug,
    });
  };
  const eyes = new Eyes({
    tell,
    isInFront: () => vscode.window.state.focused,
    begun,
    lost: (text) => void giveBack(tr('Antiphon is no longer there, so your comments were not sent.'), text),
    debug,
  });
  context.subscriptions.push(
    output,
    vscode.commands.registerCommand(ASK, (question: FarQuestion) => eyes.ask(question)),
    vscode.window.onDidChangeWindowState(() => {
      if (used.changed()) keys?.used();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('antiphon.commentShortcut') && keys?.refresh()),
    eyes,
    { dispose: () => keys?.dispose() },
  );
  // Antiphon may have been there first, as when this one was just installed. If not, it says hello itself.
  tell({ event: 'here' }).then(undefined, () => {});
}
