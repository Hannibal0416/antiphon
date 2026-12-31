import type { Conversation } from '../conversation';
import { appName, host, pickOne, type Choice } from '../host';
import { tr } from '../i18n';
import { shareTargets, ownWindow, type ShareTarget } from '../screen/screenShare';

/** What the user wanted when macOS didn't let us. */
type Wanted = 'share' | 'screenshot' | 'comment';

export async function explainScreenAccess(what: Wanted): Promise<void> {
  const { macName } = host().app;
  const open = tr('Open System Settings');
  const why =
    what === 'share'
      ? tr('macOS doesn’t let Antiphon share your screen yet.')
      : what === 'comment'
        ? tr('macOS doesn’t let you comment on your screen yet.')
        : tr('macOS doesn’t let Antiphon take screenshots yet.');
  const allow = tr('Allow {0} under System Settings → Privacy & Security → Screen & System Audio Recording. Then quit and reopen {1}.', macName, appName());
  // After an update, the switch can belong to the copy from before. In the text, because VS Code shows a detail only in a dialog.
  const isOn = tr('Is it on already? Then remove {0} from that list with −, add it again with +, and reopen it.', macName);
  const pick = await host().tell('warning', `${why} ${allow} ${isOn}`, open);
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
  if (!targets) return explainScreenAccess('share');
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
