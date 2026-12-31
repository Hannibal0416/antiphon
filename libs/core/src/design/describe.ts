import type { PageDetails } from '@antiphon/shared/screen/comments';

// What a page has, as far as it is used here. This library knows no browser.
interface El {
  id: string;
  localName: string;
  parentElement: El | null;
  /** What a framework left at it. */
  [note: string]: any;
}
type Uses = Record<string, { get: any; value: any }>;
declare const Element: { new (): El; prototype: object };
declare const Node: { prototype: object };
declare const HTMLElement: { new (): El; prototype: object };
declare const document: { documentElement: El };
declare const CSS: { escape(text: string): string };
declare function getComputedStyle(el: El): { getPropertyValue(name: string): string };

// These two run in the page, as functions of the part that the user picked. They are sent there as text, so they can use
// nothing from outside of themselves.

/** What a part of a page is. */
export interface Described {
  tag: string;
  selector: string;
  text: string;
  styles: Record<string, string>;
  details?: PageDetails;
}

/**
 * Runs in a world of its own there, where the page can change nothing that this uses. What the user typed stays in the
 * page, and so does what can be secret in an address.
 */
export function describe(this: { parentElement: El | null }, names: string[], wantsDetails = false): Described {
  const el: El = this instanceof Element ? (this as El) : (this.parentElement ?? document.documentElement);
  // A form has its fields as if they were its own properties: with one that is called "children", form.children is that field.
  const [node, element, htmlOf] = [Node, Element, HTMLElement].map((of) => Object.getOwnPropertyDescriptors(of.prototype) as unknown as Uses);
  const parentOf = (of: El): El | null => node.parentElement.get.call(of);
  const idOf = (of: El): string => element.id.get.call(of);
  const nameOf = (of: El): string => element.localName.get.call(of);
  const within = (selector: string): boolean => !!element.closest.value.call(el, selector) || !!element.querySelector.value.call(el, selector);
  const base: string = node.baseURI.get.call(el);
  const cut = (x: string, most: number) =>
    x
      .slice(0, most * 4)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, most);

  /** Without what follows a `?`. One of another server can have a secret in its path too. */
  const leads = (address: string) => {
    if (!/^[a-z][\w+.-]*:|^\/\//i.test(address)) return address.replace(/[?#].*/s, '');
    const { origin, pathname, protocol, host } = new URL(address, base);
    return origin === new URL(base).origin ? pathname : /^https?:$/.test(protocol) ? `${protocol}//${host}/…` : protocol;
  };
  const attributesOf = (of: El) =>
    ['id', 'class', 'name', 'type', 'role', 'aria-label', 'placeholder', 'alt', 'title', 'for', 'data-testid', 'href', 'src'].flatMap((name) => {
      const value = (element.getAttribute.value.call(of, name) as string | null)?.slice(0, 2000);
      if (!value || /^(?:data|blob|javascript):/i.test(value)) return [];
      try {
        return [`${name}="${cut(name === 'href' || name === 'src' ? leads(value) : value, 120).replace(/"/g, '&quot;')}"`];
      } catch {
        return [];
      }
    });
  const open = (of: El) => `<${[nameOf(of), ...attributesOf(of)].join(' ')}>`;
  const tag = open(el);

  // Each list is within a frame, or within a component of the browser.
  const levels: string[][] = [[]];
  for (let at: El | null = el; at && levels.flat().length < 12;) {
    const root: { host?: El; querySelectorAll(selector: string): { length: number } } = node.getRootNode.value.call(at);
    const [id, name]: string[] = [idOf(at), nameOf(at)];
    const parent: El | null = parentOf(at);
    const isAlone = !!id && root.querySelectorAll(`#${CSS.escape(id)}`).length === 1;
    const like = parent ? [...(element.children.get.call(parent) as Iterable<El>)].filter((x) => nameOf(x) === name) : [];
    levels[0].unshift(isAlone ? `#${CSS.escape(id)}` : like.length > 1 ? `${name}:nth-of-type(${like.indexOf(at) + 1})` : name);
    if (!isAlone && parent) {
      at = parent;
      continue;
    }
    let around: El | null = root.host ?? null;
    try {
      around ??= node.ownerDocument.get.call(at).defaultView?.frameElement ?? null;
    } catch {
      // The frame is in a page of someone else.
    }
    if (around) levels.unshift([]);
    at = around;
  }
  const selector = levels
    .map((steps) => steps.join(' > '))
    .join(' >>> ')
    .slice(0, 500);

  // What someone typed is in a value, which isn't text here, or in an element that can be edited.
  const isHtml = el instanceof HTMLElement;
  const EDITORS = '[contenteditable], [role="textbox"], .monaco-editor, .CodeMirror, .ace_editor';
  const isTyped = /^(?:input|textarea|select)$/.test(nameOf(el)) || (isHtml && htmlOf.isContentEditable.get.call(el)) || within(EDITORS);
  const text = isTyped ? '' : cut(String((isHtml ? htmlOf.innerText : node.textContent).get.call(el) ?? ''), 300);

  const look = getComputedStyle(el);
  const styles = Object.fromEntries(
    names.flatMap((name) => {
      const value = look.getPropertyValue(name);
      return value && !/^(?:0px|normal|none|rgba\(0, 0, 0, 0\)|0px none .*)$/.test(value) ? [[name, cut(value, 120)]] : [];
    }),
  );
  if (!wantsDetails) return { tag, selector, text, styles };

  // Written anew instead of taken from the page, so that only what is meant to be in it is.
  const MOST = 4000;
  let written = '';
  const write = (of: El, depth: number): void => {
    const name = nameOf(of);
    if (/^(?:script|style|noscript|template)$/.test(name)) return;
    written += open(of);
    if (/^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/.test(name)) return;
    const isLeftOut = depth > 60 || /^(?:svg|iframe|textarea|select|math|object)$/.test(name) || !!element.matches.value.call(of, EDITORS) || (of === el && isTyped);
    if (isLeftOut) written += '…';
    else
      for (let part = node.firstChild.get.call(of); part && written.length < MOST; part = node.nextSibling.get.call(part)) {
        const type: number = node.nodeType.get.call(part);
        if (type === 1) write(part, depth + 1);
        else if (type === 3) written += (node.nodeValue.get.call(part) as string).slice(0, MOST).replace(/\s+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;');
      }
    written += `</${name}>`;
  };
  write(el, 0);
  const steps: string[] = [];
  for (let at: El | null = el; at && steps.length < 30; at = parentOf(at)) {
    const classes = String(element.getAttribute.value.call(at, 'class') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 3);
    steps.unshift([nameOf(at), idOf(at) && `#${idOf(at)}`, ...classes.map((c) => `.${c}`)].join('').slice(0, 80));
  }
  const { width, height } = element.getBoundingClientRect.value.call(el);
  const html = written.length > MOST ? `${written.slice(0, MOST - 1)}…` : written;
  // The end says more than the beginning.
  const path = steps.join(' > ').slice(-500);
  return { tag, selector, text, styles, details: { html, path, size: `${Math.round(width)} × ${Math.round(height)}` } };
}

/** What a framework says about a part of a page. */
export interface Made {
  /** The innermost first. */
  components: string[];
  /** Where parts of it may be written, the best first: what the framework noted, or the calls that made it. */
  places: ({ file: string; line?: number; column?: number } | { stack: string })[];
}

/** Runs among the scripts of the page, because only they see what a framework left there. */
export function madeBy(this: { parentElement: El | null }): Made {
  type Fiber = {
    type?: unknown;
    return?: Fiber;
    _debugOwner?: { name?: unknown };
    _debugSource?: { fileName?: unknown; lineNumber?: number; columnNumber?: number };
    _debugStack?: { stack?: unknown };
  };
  type Component = { type?: { name?: unknown; __name?: unknown; __file?: unknown }; parent?: Component };
  const el: El = this instanceof Element ? (this as El) : (this.parentElement ?? document.documentElement);
  const components: string[] = [];
  const places: Made['places'] = [];
  const named = (x: unknown) => {
    // After a build, they are called "t" or "Ae".
    if (typeof x === 'string' && /^[A-Z][\w$.]{2,}$/.test(x) && components.length < 5 && components.at(-1) !== x) components.push(x);
  };
  const nameOf = (type: any): unknown =>
    typeof type === 'function' ? type.displayName || type.name : type && typeof type === 'object' ? type.displayName || nameOf(type.render ?? type.type) : undefined;
  for (let at: El | null = el; at; at = at.parentElement) {
    const react = Object.keys(at).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    if (react) {
      let n = 0;
      for (let f = at[react] as Fiber | undefined; f && n++ < 200; f = f.return) {
        named(nameOf(f.type));
        // One that ran on the server has only left its name.
        named(f._debugOwner?.name);
        if (places.length >= 8) continue;
        const { fileName, lineNumber, columnNumber } = f._debugSource ?? {};
        if (typeof fileName === 'string') places.push({ file: fileName, line: lineNumber, column: columnNumber });
        else if (typeof f._debugStack?.stack === 'string') places.push({ stack: f._debugStack.stack.slice(0, 4000) });
      }
      break;
    }
    if (at.__svelte_meta?.loc) {
      const { file, line, column } = at.__svelte_meta.loc;
      places.push({ file, line, column });
      break;
    }
    if (at.__vueParentComponent) {
      for (let c = at.__vueParentComponent as Component | undefined; c && places.length < 8; c = c.parent) {
        const { name, __name, __file } = c.type ?? {};
        named(name || __name);
        if (typeof __file === 'string') places.push({ file: __file });
      }
      break;
    }
  }
  return { components, places };
}
