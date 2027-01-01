import { randomBytes } from 'node:crypto';
import { HUB_STYLES, hubHtml } from '@antiphon/core/hub/html';
import { pageHtml } from '@antiphon/core/panel/html';
import type { AppHas } from '@antiphon/shared/app';
import { languageFor } from '@antiphon/shared/i18n/languages';

/** The address of what ships with the app, for its pages. The main process answers it. */
export const APP = 'antiphon://app';

/** What the app has. An editor is what the user has besides. */
const HAS: AppHas = {
  voice: true,
  screen: true,
  editor: false,
  openFiles: true,
  pages: false,
  claudePanel: false,
  trustPage: false,
  mac: true,
  phone: true,
  awake: true,
  finder: true,
  trash: true,
  browserWindow: true,
};
/** In a project on another laptop, nobody sits at its screen. Their microphone is with them, see `userVoice()`. */
export const hasHere = (isGuest: boolean): AppHas => (isGuest ? { ...HAS, screen: false, finder: false, browserWindow: false } : HAS);

/**
 * The page of a chat and the settings page, the same for each. What is in them comes as messages. For a project on another
 * laptop, the app makes them itself: what comes from there is never shown as a page.
 */
export function projectPages({ isGuest, displayLanguage, language }: { isGuest: boolean; displayLanguage: unknown; language: string }): { chat: string; hub: string } {
  const nonce = randomBytes(16).toString('base64');
  const file = (name: string) => `${APP}/dist/${name}`;
  const common = { theme: file('styles/theme.css'), cspSource: APP, nonce, app: { name: 'Antiphon', has: hasHere(isGuest) } };
  return {
    chat: pageHtml({
      ...common,
      css: file('styles/panel.css'),
      script: file('panel.js'),
      inTab: true,
      language: languageFor(typeof displayLanguage === 'string' ? displayLanguage : 'auto', language),
    }),
    hub: hubHtml({ ...common, css: [...HUB_STYLES.map((s) => file(`styles/${s}.css`)), file('hub.css')], dist: `${APP}/dist`, script: file('hub.js'), menuElsewhere: true }),
  };
}
