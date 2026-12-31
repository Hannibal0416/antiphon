import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathInProject } from '../inProject';

// The address of an HTML file of a project, and what a page there can load. An agent wrote it, or someone on the web, and
// nobody has read it, so it can run, but it reaches nothing outside: no other place gets to know what is in the project.

/** A scheme of its own, in a session of its own, so that the pages of the app aren't there for it. */
export const SEALED = 'antiphon-page';

/** What a page is made of. It isn't told about any other file of the project, such as one with keys. */
const TYPES: Record<string, string> = {
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  webm: 'video/webm',
};

export const typeOf = (file: string): string | undefined => TYPES[path.extname(file).slice(1).toLowerCase()];

/** `host` = the name of the view. */
export const addressOf = (host: string, file: string, part?: string): string => `${SEALED}://${host}/${file.split('/').map(encodeURIComponent).join('/')}${part ? `#${encodeURIComponent(part)}` : ''}`;

/** The file in the project that an address stands for, or undefined if it is another kind of address. */
export function fileAt(host: string, url: string): { file: string; part?: string } | undefined {
  try {
    const { protocol, hostname, pathname, hash } = new URL(url);
    if (protocol !== `${SEALED}:` || hostname !== host) return undefined;
    return { file: decodeURIComponent(pathname.slice(1)), ...(hash.length > 1 && { part: decodeURIComponent(hash.slice(1)) }) };
  } catch {
    return undefined;
  }
}

/**
 * The browser itself keeps the page in: it has no origin, so it can store nothing, and it loads only from its project.
 * `connect-src`, which would be for fetch() and the like, isn't there, so it can't read a file as text either.
 */
export const rulesFor = (host: string): Record<string, string> => {
  const own = `${SEALED}://${host}`;
  return {
    'content-security-policy': [
      // Popups are only allowed so that the app hears of a link that would open one. It never opens any.
      'sandbox allow-scripts allow-popups',
      "default-src 'none'",
      `script-src ${own} 'unsafe-inline' 'unsafe-eval' data: blob:`,
      `style-src ${own} 'unsafe-inline' data: blob:`,
      `img-src ${own} data: blob:`,
      `font-src ${own} data: blob:`,
      `media-src ${own} data: blob:`,
      'worker-src blob:',
      // See sealedPreload.ts.
      "require-trusted-types-for 'script'",
      "form-action 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
    // A window of its own could look like one of the app, and ask for a password.
    'permissions-policy': ['picture-in-picture', 'fullscreen', 'clipboard-read', 'clipboard-write', 'camera', 'microphone', 'display-capture', 'geolocation'].map((what) => `${what}=()`).join(', '),
    'x-dns-prefetch-control': 'off',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    // Scripts that are modules ask for it, because the page has no origin.
    'access-control-allow-origin': '*',
  };
};

export interface Served {
  /** The whole path. */
  file: string;
  type: string;
  /** It isn't there, but could come. */
  isMissing?: boolean;
}

/** What is at an address of a view, for a page of this project. */
export function servedAt(folder: string, host: string, url: string): Served | undefined {
  const at = fileAt(host, url);
  if (!at) return undefined;
  const real = fs.realpathSync(folder);
  const name = pathInProject(folder, at.file);
  if (!name) {
    const file = path.resolve(real, at.file);
    const type = typeOf(file);
    return type && file.startsWith(real + path.sep) && !fs.existsSync(file) ? { file, type, isMissing: true } : undefined;
  }
  const type = typeOf(name);
  const file = path.join(real, name);
  return type && fs.statSync(file).isFile() ? { file, type } : undefined;
}
