import * as fs from 'node:fs';
import * as path from 'node:path';
import { OWN } from '@antiphon/shared/desk/messages';
import { attributesOf, type Style } from '@antiphon/shared/desk/style';

/** The address of the window's own page, and of all that ships with the app. The pages of each project are at pagesOf(). */
export const APP = 'antiphon://app';

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

/** The page of a window. libs/ui/src/desk fills it. Only the one with the chats, `desk`, has pages in frames; `own` shows one thing. */
export const deskHtml = (nonce: string, script: 'desk' | 'own' = 'desk'): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${APP}; img-src ${APP} data:; font-src ${APP}; frame-src ${script === 'desk' ? 'antiphon:' : "'none'"}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${APP}/dist/styles/theme.css">
<link rel="stylesheet" href="${APP}/dist/styles/pointing.css">
<link rel="stylesheet" href="${APP}/dist/styles/file.css">
<link rel="stylesheet" href="${APP}/dist/styles/xterm.css">
<link rel="stylesheet" href="${APP}/dist/styles/desk.css">
<title>Antiphon</title>
</head>
<body>
<script nonce="${nonce}" src="${APP}/dist/${script}.js"></script>
</body>
</html>`;

export interface Found {
  headers: Record<string, string>;
  body: string | Buffer;
}

/** Whether this is the page of a chat, or the settings page of a project. */
export const isPage = (address: string): boolean => /^antiphon:\/\/p\d+\/\w+$/.test(address);

/** A page as the user wants it to look from its first moment on. */
function styled(html: string, style: Style): string {
  const all = Object.entries(attributesOf(style)).flatMap(([name, value]) => (value === undefined ? [] : [`data-${name}="${value}"`]));
  return html.replace('<html ', `<html ${all.join(' ')} `);
}

/** What is at an address, or undefined. Files come only from the folder that ships with the app. */
export function pageAt(address: string, o: { root: string; nonce: string; style: Style; html(project: string, page: string): string | undefined }): Found | undefined {
  const { pathname, protocol, host } = new URL(address);
  if (protocol !== 'antiphon:') return undefined;
  if (host !== 'app') {
    const body = isPage(address) ? o.html(host, pathname.slice(1)) : undefined;
    return body === undefined ? undefined : { headers: { 'content-type': 'text/html' }, body: styled(body, o.style) };
  }
  // Never in a frame, where a page could look into it.
  const script = pathname === '/' ? 'desk' : new RegExp(`^${OWN}w\\d+$`).test(pathname) ? 'own' : undefined;
  if (script) return { headers: { 'content-type': 'text/html', 'x-frame-options': 'DENY' }, body: styled(deskHtml(o.nonce, script), o.style) };
  const type = TYPES[path.extname(pathname)];
  const file = path.join(o.root, path.posix.normalize(decodeURIComponent(pathname)));
  if (!type || !['dist', 'media'].some((dir) => file.startsWith(path.join(o.root, dir) + path.sep))) return undefined;
  try {
    // The pages of the projects have other addresses, and a font has to allow that.
    return { headers: { 'content-type': type, 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) };
  } catch {
    return undefined;
  }
}
