import { randomUUID } from 'node:crypto';
import { isOwn } from '@antiphon/shared/desk/pages';
import { host } from '../host';

/** What the user allowed for good. With the secrets, as an agent could write into a file. */
const SITES = 'browser.sites';
const STARTS = 'browser.starts';
const NO_SANDBOX = 'browser.noSandbox';
/** When the user had all of it forgotten, for the chats that are open, also in other windows. */
const FORGOTTEN = 'browser.forgotten';
const MOST = 500;

/** No site at all: an empty tab, or one of which nothing came. Free for an agent, as the user's own pages are. */
const NOTHING = /^(?:about:blank|about:srcdoc|chrome-error:\/\/chromewebdata\/)$/;

/**
 * The site of an address, as the user is asked about it. Empty for what an agent may always use: the pages of this computer,
 * and an empty tab. Undefined for what it may never see, such as a file or the settings of the browser.
 */
export function siteOf(address: string): string | undefined {
  if (!address || NOTHING.test(address)) return '';
  // Made by a page, whose address follows.
  const text = address.replace(/^blob:/, '');
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  if (!/^https?:$/.test(url.protocol)) return undefined;
  return isOwn(url) ? '' : url.hostname.replace(/^www\.(?=.+\.)/, '').replace(/\.$/, '');
}

async function list(): Promise<string[]> {
  try {
    const all: unknown = JSON.parse((await host().secrets.get(SITES)) ?? '[]');
    return Array.isArray(all) ? all.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const allowedSites = list;

export async function allowForGood(site: string): Promise<void> {
  await host().secrets.store(SITES, JSON.stringify([...new Set([...(await list()), site])].slice(-MOST)));
}

const said = (name: string) => ({
  is: async (): Promise<boolean> => (await host().secrets.get(name)) === 'yes',
  yes: async (): Promise<void> => host().secrets.store(name, 'yes'),
});
/** The user lets agents start the browser, which downloads Playwright the first time. */
export const mayStart = said(STARTS);
/** The browser may run without its sandbox, on a computer where that can't work. */
export const noSandbox = said(NO_SANDBOX);

export const forgotten = async (): Promise<string> => (await host().secrets.get(FORGOTTEN)) ?? '';

export async function forgetSites(): Promise<void> {
  await host().secrets.store(FORGOTTEN, randomUUID());
  for (const name of [SITES, STARTS, NO_SANDBOX]) await host().secrets.delete(name);
}
