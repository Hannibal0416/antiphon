import { createHash } from 'node:crypto';
import { session, type Session } from 'electron';
import { isOwnPage } from '../ownPage';

// The page that the user works on, from a server on this computer. It can use the web as in a browser, but it can only
// be a page of this computer: a site of the web in here would have none of the protection that a browser gives.

const prepared = new WeakSet<Session>();

/** Where the pages of a project keep what they store: apart from the browser, the app and the other projects. */
export function sessionOf(folder: string): Session {
  const it = session.fromPartition(`persist:page-${createHash('sha256').update(folder).digest('hex').slice(0, 16)}`);
  if (prepared.has(it)) return it;
  prepared.add(it);
  // Some pages do something else in Electron.
  it.setUserAgent(it.getUserAgent().replace(/ (?!Mozilla|AppleWebKit|Chrome|Safari)[\w.@-]+\/[\w.-]+(?= |$)/g, ''));
  it.webRequest.onBeforeRequest(({ url, resourceType }, done) => done({ cancel: resourceType === 'mainFrame' ? !isOwnPage(url) : !/^(?:https?|wss?|data|blob|about):/.test(url) }));
  // A server on this computer mostly made its certificate by itself. -3: as Chromium would decide.
  it.setCertificateVerifyProc(({ hostname }, done) => done(isOwnPage(`https://${hostname}/`) ? 0 : -3));
  it.setPermissionRequestHandler((_, what, answer) => answer(MAY.has(what)));
  it.setPermissionCheckHandler((_, what) => MAY.has(what));
  it.setDevicePermissionHandler(() => false);
  it.on('will-download', (e) => e.preventDefault());
  return it;
}

/** Without a question. Who needs more opens the page in the browser. */
const MAY = new Set(['clipboard-sanitized-write']);

export async function forget(folder: string): Promise<void> {
  const it = sessionOf(folder);
  await Promise.all([it.clearStorageData(), it.clearCache(), it.clearAuthCache()]);
}
