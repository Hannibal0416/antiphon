import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { Readable } from 'node:stream';
import { session, type Session, type WebContents } from 'electron';
import { isOwnPage } from '@antiphon/core/design/ownPage';
import { pathOf } from './pageFiles';
import { typeOf } from './sealed';

// The page that the user works on, from a server on this computer or from a file (see pageFiles.ts). It can use the web as in a browser, but it can only
// be a page of this computer: a site of the web in here would have none of the protection that a browser gives.

const prepared = new WeakSet<Session>();

/** What a page may load from a file. It can't read one as text, as in a browser, so `xhr`, which is fetch() too, isn't here. */
const FROM_FILES = new Set(['mainFrame', 'subFrame', 'stylesheet', 'script', 'image', 'font', 'media']);

export interface SessionHost {
  /** A page wants to save a file. */
  saves(page: WebContents, name: string, url: string): void;
  /** Whether the page with this number may load this file. */
  mayLoad(page: number | undefined, url: string): boolean;
}

/** Every address of the computer at once. For Chromium it isn't one of `localhost`, and would lead past the proxy to this Mac. */
const ALL_OWN = /^(\w+:\/\/)(?:0\.0\.0\.0|\[::\])(?=[:/]|$)/;
const PROXIED = new WeakMap<Session, number>();

/**
 * What the pages of a project on another laptop ask `localhost` for goes to this proxy, and the rest to the web as from any page.
 * Without the last rule, Chromium would go to this Mac itself, and show what runs here as if it were there.
 */
export async function goThrough(it: Session, port: number): Promise<void> {
  if (PROXIED.get(it) === port) return;
  await it.setProxy({ mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${port}`, proxyBypassRules: '*;<-loopback>' });
  PROXIED.set(it, port);
}

/** Where the pages of a project keep what they store: apart from the browser, the app and the other projects. `key`: see `keyOf()`. */
export function sessionOf(key: string, isThere: boolean, { saves, mayLoad }: SessionHost): Session {
  const it = session.fromPartition(`persist:page-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`);
  if (prepared.has(it)) return it;
  prepared.add(it);
  // Some pages do something else in Electron.
  it.setUserAgent(it.getUserAgent().replace(/ (?!Mozilla|AppleWebKit|Chrome|Safari)[\w.@-]+\/[\w.-]+(?= |$)/g, ''));
  it.webRequest.onBeforeRequest(({ url, resourceType, webContentsId }, done) => {
    if (/^file:/i.test(url)) return done({ cancel: !FROM_FILES.has(resourceType) || !mayLoad(webContentsId, url) });
    // The page of a WebSocket can't be led elsewhere.
    if (isThere && ALL_OWN.test(url)) return done(/^http/.test(url) ? { redirectURL: url.replace(ALL_OWN, '$1localhost') } : { cancel: true });
    done({ cancel: resourceType === 'mainFrame' ? !isOwnPage(url) : !/^(?:https?|wss?|data|blob|about):/.test(url) });
  });
  // In place of Electron's own, which gives a page any file. What isn't stopped above comes here.
  it.protocol.handle('file', ({ url }) => fileOf(url));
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

async function fileOf(url: string): Promise<Response> {
  const nothing = () => new Response('There is nothing here', { status: 404 });
  try {
    const file = fs.realpathSync(pathOf(url)!);
    const type = typeOf(file);
    if (!type) return nothing();
    // Not over a link that took its place since it was looked at.
    const opened = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    return new Response(Readable.toWeb(opened.createReadStream()) as ReadableStream, { headers: { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
  } catch {
    return nothing();
  }
}

/** Without a question. Who needs more opens the page in the browser. */
const MAY = new Set(['clipboard-sanitized-write']);

export const forget = (it: Session): Promise<unknown> => Promise.all([it.clearStorageData(), it.clearCache(), it.clearAuthCache()]);

/** What went wrong, for people. The codes are Chromium's. */
export function wordsFor(code: number, name: string): string {
  switch (code) {
    case -20:
      return 'this file isn’t there, or can’t be read here.';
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
