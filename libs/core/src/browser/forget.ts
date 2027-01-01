import * as fs from 'node:fs';
import { playwright, profileDir } from './playwright';
import { forgetSites } from './sites';

/** All that the user allowed for the browser of the agents, and all that it keeps. */
export async function forgetBrowser(): Promise<void> {
  const browser = playwright();
  browser.close();
  if (browser.hold.isOpen) throw new Error('the browser is open in another window of Antiphon. Close it there first');
  await forgetSites();
  // Chrome may still write into it for a moment while it ends.
  await fs.promises.rm(profileDir(), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
