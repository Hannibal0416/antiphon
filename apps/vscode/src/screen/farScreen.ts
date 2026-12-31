import * as vscode from 'vscode';
import { FarScreen, NoEyes } from '@antiphon/core/screen/far/farScreen';
import { ASK, TELL, type FarEvent } from '@antiphon/core/screen/far/messages';
import { errMessage } from '@antiphon/core/util';

/** The other extension has the same publisher. */
const eyesOf = ({ extension }: vscode.ExtensionContext) => `${extension.id.split('.')[0]}.antiphon-screen`;

/** The screen of the user, who sits at another computer: Antiphon Screen runs there. Undefined in a browser, where no extension gets to the screen. */
export function screenOverThere(context: vscode.ExtensionContext, debug: (text: string) => void): FarScreen | undefined {
  if (vscode.env.uiKind !== vscode.UIKind.Desktop) return undefined;
  const far = new FarScreen({
    // VS Code finds the command on whichever computer it is, and starts its extension.
    ask: async (question) => {
      try {
        return await vscode.commands.executeCommand(ASK, question);
      } catch (err) {
        throw errMessage(err).includes(`'${ASK}' not found`) ? new NoEyes() : err;
      }
    },
    // VS Code puts it on the user's computer, because its package.json says that it belongs there.
    install: () => vscode.commands.executeCommand('workbench.extensions.installExtension', eyesOf(context)),
    debug,
  });
  context.subscriptions.push(vscode.commands.registerCommand(TELL, (event: FarEvent) => far.heard(event)));
  return far;
}
