import hljs from 'highlight.js/lib/common';
import MarkdownIt from 'markdown-it';
import { tr } from './words';

/**
 * Runs in the panel. Turns Claude's markdown into HTML. Raw HTML in a reply is
 * shown as text, never used, and pictures become links, so a reply can't load
 * or run anything.
 */
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
// Otherwise "main.py" and "run.sh" would become web links: .py and .sh are real domains.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
md.disable('image');
// Some agents link to files this way. It never becomes the address of a link, see link_open below.
const allowed = md.validateLink.bind(md);
md.validateLink = (url) => /^file:/i.test(url) || allowed(url);

const esc = md.utils.escapeHtml;

md.renderer.rules.fence = (tokens, i) => {
  const { content, info } = tokens[i];
  const lang = info.trim().split(/\s+/)[0];
  const code = lang && hljs.getLanguage(lang) ? hljs.highlight(content, { language: lang, ignoreIllegals: true }).value : esc(content);
  return `<div class="code"><div class="codeHead"><span>${esc(lang)}</span><button type="button" class="copy">${esc(tr('Copy'))}</button></div><pre><code>${code}</code></pre></div>`;
};
md.renderer.rules.code_block = (tokens, i) => `<div class="code"><pre><code>${esc(tokens[i].content)}</code></pre></div>`;

/** `src/panel.ts:42` in a reply opens that file. */
const FILE = /^(?=.*\/|.*:\d)[\w@.~+/-]*\w\.\w{1,10}(?::\d+(?:[-:]\d+)?)?$/;
md.renderer.rules.code_inline = (tokens, i) => {
  const text = tokens[i].content;
  const code = `<code>${esc(text)}</code>`;
  return FILE.test(text) ? `<a href="#" data-file="${esc(text)}">${code}</a>` : code;
};
md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
  const href = String(tokens[i].attrGet('href') ?? '');
  if (!/^(?:https?|mailto):/i.test(href)) {
    tokens[i].attrSet('data-file', href);
    tokens[i].attrSet('href', '#');
  } else {
    tokens[i].attrSet('title', href);
  }
  return self.renderToken(tokens, i, options);
};

export function render(text: string): string {
  return md.render(text);
}
