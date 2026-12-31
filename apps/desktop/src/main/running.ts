import { createHash } from 'node:crypto';
import { session, type Session, type WebContents } from 'electron';
import { isOwnPage } from '@antiphon/core/design/ownPage';

// The page that the user works on, from a server on this computer. It can use the web as in a browser, but it can only
// be a page of this computer: a site of the web in here would have none of the protection that a browser gives.

const prepared = new WeakSet<Session>();

/** Where the pages of a project keep what they store: apart from the browser, the app and the other projects. `saves` = a page wants to save a file. */
export function sessionOf(folder: string, saves: (page: WebContents, name: string, url: string) => void): Session {
  const it = session.fromPartition(`persist:page-${createHash('sha256').update(folder).digest('hex').slice(0, 16)}`);
  if (prepared.has(it)) return it;
  prepared.add(it);
  // Some pages do something else in Electron.
  it.setUserAgent(it.getUserAgent().replace(/ (?!Mozilla|AppleWebKit|Chrome|Safari)[\w.@-]+\/[\w.-]+(?= |$)/g, ''));
  it.webRequest.onBeforeRequest(({ url, resourceType }, done) => done({ cancel: resourceType === 'mainFrame' ? !isOwnPage(url) : !/^(?:https?|wss?|data|blob|about):/.test(url) }));
  // A server on this computer mostly made its certificate by itself. -3: as Chromium would decide.
  it.setCertificateVerifyProc(({ hostname }, done) => done(isOwnPage(`https://${hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname}/`) ? 0 : -3));
  it.setPermissionRequestHandler((_, what, answer) => answer(MAY.has(what)));
  it.setPermissionCheckHandler((_, what) => MAY.has(what));
  it.setDevicePermissionHandler(() => false);
  it.on('will-download', (e, item, page) => {
    e.preventDefault();
    saves(page, item.getFilename(), item.getURL());
  });
  return it;
}

/** Without a question. Who needs more opens the page in the browser. */
const MAY = new Set(['clipboard-sanitized-write']);

export const forget = (it: Session): Promise<unknown> => Promise.all([it.clearStorageData(), it.clearCache(), it.clearAuthCache()]);

/** What went wrong, for people. The codes are Chromium's. */
export function wordsFor(code: number, name: string): string {
  switch (code) {
    case -102:
      return 'nothing answers there. Is its server running?';
    case -7:
    case -118:
      return 'it takes too long to answer.';
    case -107:
      return 'its server doesn’t use https. Try the address with http://';
    case -324:
    case -101:
      return 'its server ended the connection without an answer.';
    case -312:
      return 'no browser opens a page at this port, because other programs use it.';
    default:
      return `it could not be loaded${name ? ` (${name})` : ''}.`;
  }
}
