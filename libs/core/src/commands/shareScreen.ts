import type { Conversation } from '../conversation';
import { appName, host } from '../host';
import { tr } from '../i18n';
import { userScreen } from '../screen/userScreen';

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

/** Lets the user choose what Claude can see, then shares it until they stop. */
export async function shareScreen(c: Conversation): Promise<void> {
  const target = await userScreen().choose();
  if (target === 'denied') return explainScreenAccess('share');
  if (target) c.startSharing(target);
}
