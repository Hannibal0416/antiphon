import type { Conversation } from '../conversation';
import { appName, host, pickOne, type Choice } from '../host';
import { shareTargets, ownWindow, type ShareTarget } from '../screen/screenShare';

export async function explainScreenAccess(what: string): Promise<void> {
  const open = 'Open System Settings';
  const pick = await host().tell(
    'warning',
    `To ${what}, allow ${host().app.macName} under System Settings → Privacy & Security → Screen & System Audio Recording. Then quit and reopen ${appName()}.`,
    open,
  );
  if (pick === open) {
    await host().openOutside('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  }
}

interface ShareItem extends Choice {
  target?: ShareTarget;
}

/** Lets the user choose what Claude can see, then shares it until they stop. */
export async function shareScreen(c: Conversation): Promise<void> {
  const targets = await shareTargets();
  if (!targets) return explainScreenAccess('share your screen');
  const own = ownWindow(targets);
  const item = (t: ShareTarget, icon: string): ShareItem => ({ label: t.label, icon, target: t });
  const separator = (label: string): ShareItem => ({ label, heading: true });
  const picked = await pickOne(
    [
      ...(own ? [{ ...item(own, 'window'), label: `This ${appName()} window`, description: own.label }] : []),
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
