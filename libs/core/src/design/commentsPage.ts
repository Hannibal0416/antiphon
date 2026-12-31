import { WORDS } from '@antiphon/shared/i18n/languages';
import { displayLanguage, tr } from '../i18n';
import { aboutApp, escaped } from '../page';
import { wordsElement } from '../panel/html';

/** The styles of the page, as files of dist/styles/. */
export const COMMENTS_STYLES = ['comments', 'pointing'];

export interface CommentsPageOptions {
  css: unknown[];
  script: unknown;
  cspSource: string;
  nonce: string;
  /** The name of the chat that gets the comments. */
  chat: string;
}

/** The page on which the user writes comments on a web page. libs/ui/src/comments fills it. */
export function commentsHtml(o: CommentsPageOptions): string {
  const language = displayLanguage();
  return `<!doctype html>
<html lang="${language}" ${aboutApp()}>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${o.cspSource}; img-src data:; script-src 'nonce-${o.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
${o.css.map((c) => `<link rel="stylesheet" href="${c}">`).join('\n')}
<title>${escaped(tr('Comment on a web page'))}</title>
</head>
<body>
<main id="room" data-to="${escaped(`${tr('To')} ${o.chat}`)}"><div id="still"></div></main>
<div id="bar" class="points"></div>
${language === 'en' ? '' : `${wordsElement(WORDS[language])}\n`}<script nonce="${o.nonce}" src="${o.script}"></script>
</body>
</html>`;
}
