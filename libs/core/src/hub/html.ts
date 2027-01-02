import type { AppHas } from '@antiphon/shared/app';
import { aboutApp } from '../page';

/** The styles of the page, in this order, without `hub.css` of its script. */
export const HUB_STYLES = ['hub', 'file', 'agents', 'skills', 'hooks', 'copies', 'workflows', 'runs', 'inbox', 'assistants', 'board', 'accounts', 'apps', 'schedules'];

export interface HubHtmlOptions {
  css: unknown[];
  script: unknown;
  /** The folder of the script, for those that are only loaded when they are needed. */
  dist: unknown;
  cspSource: string;
  nonce: string;
  /** The menu shows only signs. */
  folded?: boolean;
  /** The app has the menu in its own window. */
  menuElsewhere?: boolean;
  /** Colors for an app that gives its pages none. */
  theme?: string;
  /** Where it is shown, if that isn't the app of this window. */
  app?: { name: string; has: AppHas };
}

/** The settings page. libs/ui/src/hub fills it. */
export function hubHtml(o: HubHtmlOptions): string {
  return `<!doctype html>
<html lang="en" ${aboutApp(o.app)}>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${o.cspSource}; img-src https://avatars.githubusercontent.com; ${o.theme ? `font-src ${o.cspSource}; ` : ''}script-src 'nonce-${o.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
${[...(o.theme ? [o.theme] : []), ...o.css].map((c) => `<link rel="stylesheet" href="${c}">`).join('\n')}
<title>Antiphon</title>
</head>
<body${o.menuElsewhere ? ' class="menuElsewhere"' : o.folded ? ' class="menuFolded"' : ''}>
<nav id="menu" aria-label="Pages"></nav>
<main>
<header id="heading"></header>
<div id="problem" role="alert" hidden></div>
<div id="pages"></div>
</main>
<script nonce="${o.nonce}" data-dist="${o.dist}" src="${o.script}"></script>
</body>
</html>`;
}
