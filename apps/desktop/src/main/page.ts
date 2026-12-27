import * as fs from 'node:fs';
import * as path from 'node:path';

/** The address of everything that the window shows. Only the app can answer it. */
export const APP = 'antiphon://app';

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

/** The page of the window. libs/ui/src/desk fills it, and shows the pages of the chats in it. */
export const deskHtml = (nonce: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${APP}; img-src ${APP}; frame-src ${APP}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${APP}/dist/styles/theme.css">
<link rel="stylesheet" href="${APP}/dist/styles/desk.css">
<title>Antiphon</title>
</head>
<body>
<script nonce="${nonce}" src="${APP}/dist/desk.js"></script>
</body>
</html>`;

export interface Found {
  type: string;
  body: string | Buffer;
}

/** What is at an address, or undefined. Files come only from the folder that ships with the app. */
export function pageAt(address: string, o: { root: string; nonce: string; html(project: string, page: string): string | undefined }): Found | undefined {
  const { pathname, protocol, host } = new URL(address);
  if (protocol !== 'antiphon:' || host !== 'app') return undefined;
  if (pathname === '/') return { type: 'text/html', body: deskHtml(o.nonce) };
  const page = /^\/page\/(\w+)\/(\w+)$/.exec(pathname);
  if (page) {
    const body = o.html(page[1], page[2]);
    return body === undefined ? undefined : { type: 'text/html', body };
  }
  const type = TYPES[path.extname(pathname)];
  const file = path.join(o.root, path.posix.normalize(decodeURIComponent(pathname)));
  if (!type || !['dist', 'media'].some((dir) => file.startsWith(path.join(o.root, dir) + path.sep))) return undefined;
  try {
    return { type, body: fs.readFileSync(file) };
  } catch {
    return undefined;
  }
}
