import MarkdownIt from 'markdown-it';
import { button, make } from '../elements';
import { colored, costOf } from '../colors';

export interface PreviewHost {
  /** The whole path of the project's folder. */
  folder: string;
  /** Another file of the project, by its path in it. `part` = the text after #, such as a heading. */
  show(file: string, part?: string, line?: number): void;
  /** In the browser. */
  browse(url: string): void;
}

/** Drawing a longer one would hold up the window. It is shown as code. */
export const MOST_PREVIEW = 500_000;

const md = new MarkdownIt({ html: true, linkify: true });
// Otherwise "main.py" and "run.sh" would become web links: .py and .sh are real domains.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
const esc = md.utils.escapeHtml;
/** HTML in the file is text. Only what everybody uses to break a line does something, and a comment isn't meant to be seen. */
const inline = (html: string) => (/^<br\s*\/?>$/i.test(html) ? '<br>' : /^<!--[^]*-->$/.test(html) ? '' : esc(html));
md.renderer.rules.html_inline = (tokens, i) => inline(tokens[i].content);
md.renderer.rules.html_block = (tokens, i, _options, env) => {
  const { content } = tokens[i];
  // One without an end goes on to the end of the file.
  const text = content.replace(/<!--[^]*?(?:-->|$)/g, '').trim();
  // What stands behind a comment is ordinary text.
  if (text && /^\s*<!--/.test(content)) return md.render(text, env);
  return text && `<p class="html">${esc(text).replace(/&lt;br\s*\/?&gt;/gi, '<br>')}</p>`;
};
md.renderer.rules.fence = (tokens, i, _options, env) => {
  const { content, info } = tokens[i];
  const cost = costOf(content);
  const budget = env as { left: number };
  const isTooMuch = cost > budget.left;
  if (!isTooMuch) budget.left -= cost;
  return `<pre><code>${(!isTooMuch && colored(info.trim().split(/\s+/)[0], content)) || esc(content)}</code></pre>`;
};
// It would come as a style of its own, which the window doesn't allow.
for (const cell of ['th_open', 'td_open'])
  md.renderer.rules[cell] = (tokens, i, options, _env, self) => {
    const side = /text-align:(\w+)/.exec(String(tokens[i].attrGet('style')))?.[1];
    tokens[i].attrs = side ? [['data-side', side]] : null;
    return self.renderToken(tokens, i, options);
  };

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // a plain "%" in it
  }
}

/** The path in the project that a link in one of its files leads to, as on GitHub: one that begins with / begins at the top. Undefined if it leads out of it. */
export function pathFrom(file: string, link: string): string | undefined {
  const to = decoded(link);
  const parts = to.startsWith('/') ? [] : file.split('/').slice(0, -1);
  for (const part of to.split('/')) {
    if (part === '..') {
      if (!parts.pop()) return undefined;
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/') || undefined;
}

/** What a heading is called in a link, as on GitHub. */
const partOf = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/\s/g, '-');

/**
 * A Markdown file as it is meant to be seen. Nothing in it can load or run anything: HTML is text, a picture comes from
 * the project or is a link, and a link says to the host where the user wants to go.
 */
export function preview(file: string, text: string, host: PreviewHost): DocumentFragment {
  // What some programs write at the top for themselves.
  const [top = '', head = ''] = /^---\n([^]*?)\n---(?:\n|$)/.exec(text) ?? [];
  const made = document.createElement('template');
  // In a template, nothing loads yet.
  made.innerHTML = md.render(text.slice(top.length), { left: 1 });
  const { content } = made;
  if (head) content.prepend(make('pre', 'head', head));
  for (const a of content.querySelectorAll('a')) link(a, file, host);
  for (const img of content.querySelectorAll('img')) picture(img, file, host);
  const seen = new Map<string, number>();
  for (const h of content.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')) {
    const part = partOf(h.textContent!);
    const times = seen.get(part) ?? 0;
    seen.set(part, times + 1);
    // Not as an ID: those belong to the window.
    h.dataset.part = times ? `${part}-${times}` : part;
  }
  for (const li of content.querySelectorAll('li')) task(li);
  for (const table of content.querySelectorAll('table')) {
    const place = make('div', 'table');
    table.replaceWith(place);
    place.append(table);
  }
  return content;
}

function link(a: HTMLAnchorElement, file: string, host: PreviewHost): void {
  const href = a.getAttribute('href') ?? '';
  a.setAttribute('href', '#');
  a.title = href;
  const isWeb = /^(?:https?|mailto):/i.test(href);
  const [, whole, part] = /^([^#?]*)[^#]*(?:#(.*))?$/s.exec(href)!;
  // As agents write it: src/a.ts:12, and often with the whole path.
  const at = /:(\d+)(?:[-:]\d+)?$/.exec(whole);
  const isAt = !!at && /[./]/.test(whole.slice(0, at.index));
  const path = isAt ? whole.slice(0, at.index) : whole;
  const line = isAt ? at[1] : undefined;
  const to = path ? pathFrom(file, path.startsWith(`${host.folder}/`) ? path.slice(host.folder.length) : path) : file;
  // No other kind of address is opened.
  if (!isWeb && (!to || /^[a-z][a-z\d+.-]*:/i.test(path) || href.startsWith('//'))) return void a.replaceWith(...a.childNodes);
  const go = (e: Event) => {
    e.preventDefault();
    if (isWeb) host.browse(href);
    else host.show(to!, part && decoded(part), Number(line ?? /^L(\d+)/.exec(part ?? '')?.[1]) || undefined);
  };
  a.addEventListener('click', go);
  // The middle button too would open something by itself.
  a.addEventListener('auxclick', (e) => (e.button === 1 ? go(e) : e.preventDefault()));
}

function picture(img: HTMLImageElement, file: string, host: PreviewHost): void {
  const from = img.getAttribute('src') ?? '';
  // It is in the file itself.
  if (/^data:image\/(?:png|jpeg|gif|webp);/i.test(from)) return;
  img.removeAttribute('src');
  const web = /^(?:https?:)?\/\//i.exec(from);
  if (web) {
    // Loading it would tell its server that the user reads this.
    const url = from.startsWith('//') ? `https:${from}` : from;
    const open = button(img.alt || 'Picture', 'link', () => host.browse(url));
    open.title = `A picture on the web, which isn’t loaded: ${url}`;
    // A link around it leads somewhere else, and there can be only one.
    if (img.closest('a')) img.replaceWith(make('span', '', img.alt || 'Picture'));
    else img.replaceWith(open);
    return;
  }
  const whole = from.replace(/[?#].*$/s, '');
  const path = pathFrom(file, whole.startsWith(`${host.folder}/`) ? whole.slice(host.folder.length) : whole);
  if (path && !/^[a-z][a-z\d+.-]*:/i.test(from)) img.dataset.picture = path;
  else img.replaceWith(img.alt || 'Picture');
}

/** `- [ ]` and `- [x]` */
function task(li: HTMLElement): void {
  const first = (li.firstElementChild?.matches('p') ? li.firstElementChild : li).firstChild;
  const [mark] = (first instanceof Text && /^\[[ xX]\]\s/.exec(first.data)) || [];
  if (!mark) return;
  (first as Text).data = (first as Text).data.slice(mark.length);
  const box = make('input', '');
  box.type = 'checkbox';
  box.checked = mark[1] !== ' ';
  box.disabled = true;
  first!.before(box, ' ');
  li.classList.add('task');
}
