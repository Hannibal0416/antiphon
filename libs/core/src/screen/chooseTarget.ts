import { appName, pickOne, type Choice } from '../host';
import { shareTargets, ownWindow, type ShareTarget } from './screenShare';

interface ShareItem extends Choice {
  target?: ShareTarget;
}

/** The user chooses one of the windows and displays of this computer. Undefined if they chose none. */
export async function chooseTarget(): Promise<ShareTarget | 'denied' | undefined> {
  const targets = await shareTargets();
  if (!targets) return 'denied';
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
  return picked?.target;
}
