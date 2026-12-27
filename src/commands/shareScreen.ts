import * as vscode from 'vscode';
import type { Conversation } from '@antiphon/core/conversation';
import { shareTargets, vscodeWindow, type ShareTarget } from '@antiphon/core/screen/screenShare';

export async function explainScreenAccess(what: string): Promise<void> {
  const open = 'Open System Settings';
  const pick = await vscode.window.showWarningMessage(
    `To ${what}, allow Visual Studio Code under System Settings → Privacy & Security → Screen & System Audio Recording. Then quit and reopen VS Code.`,
    open,
  );
  if (pick === open) {
    await vscode.env.openExternal(vscode.Uri.parse('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'));
  }
}

interface ShareItem extends vscode.QuickPickItem {
  target?: ShareTarget;
}

/** Lets the user choose what Claude can see, then shares it until they stop. */
export async function shareScreen(c: Conversation): Promise<void> {
  const targets = await shareTargets();
  if (!targets) return explainScreenAccess('share your screen');
  const own = vscodeWindow(targets);
  const item = (t: ShareTarget, icon: string): ShareItem => ({ label: `$(${icon}) ${t.label}`, target: t });
  const separator = (label: string): ShareItem => ({ label, kind: vscode.QuickPickItemKind.Separator });
  const picked = await vscode.window.showQuickPick(
    [
      ...(own ? [{ ...item(own, 'window'), label: '$(window) This VS Code window', description: own.label }] : []),
      separator('Other windows'),
      ...targets.filter((t) => t.kind === 'window' && t !== own).map((t) => item(t, 'browser')),
      separator('Everything on a screen, including notifications'),
      ...targets.filter((t) => t.kind === 'screen').map((t) => item(t, 'device-desktop')),
    ],
    {
      title: 'Antiphon: what should Claude see?',
      placeHolder: 'Claude gets a picture with your messages until you stop sharing',
      matchOnDescription: true,
    },
  );
  if (picked?.target) c.startSharing(picked.target);
}
