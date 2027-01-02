import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';
import { VoicePanel } from '../../apps/vscode/src/panel/panel';
import { BUILT } from './built';

/** The real page of the panel, with its built scripts, in a simulated browser. */
/** `inTab`: as a tab of the editor. `inDesktop`: in the window of the desktop app, which has no VS Code to talk to. `without`: what the app hasn't got, as it writes it into the page. */
export function openPanel(o: { inTab?: boolean; inDesktop?: boolean; without?: string } = {}) {
  const html: string = (new VoicePanel('' as never, { receive() {}, front() {}, changed() {}, closed() {} }) as any).html({ asWebviewUri: (u: string) => u, cspSource: 'x' });
  const scripts = [...html.matchAll(/<script nonce="[^"]*" src="([^"]+)">/g)].map((m) => path.join(BUILT, m[1]));
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e: Error) => errors.push(e.message));
  const dom = new JSDOM(html.replace(/<script nonce[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', virtualConsole });
  const { window } = dom;
  window.document.body.classList.toggle('tab', o.inTab ?? false);
  if (o.without) window.document.documentElement.dataset.without = o.without;
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  const sent: PanelCommand[] = [];
  const kept: unknown[] = [];
  if (!o.inDesktop) window.acquireVsCodeApi = () => ({ postMessage: (m: PanelCommand) => sent.push(structuredClone(m)), setState: (s: unknown) => kept.push(structuredClone(s)) });
  // Missing from the simulated browser.
  window.CSS = { escape: (s: string) => s };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.ResizeObserver = class {
    constructor(resized: () => void) {
      window.resized = resized;
    }
    observe() {}
  };
  window.IntersectionObserver = class {
    constructor(seen: (all: object[]) => void) {
      window.seen = () => seen([{ isIntersecting: true }]);
    }
    observe() {}
  };
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event('close'));
  };
  for (const s of scripts) vm.runInContext(fs.readFileSync(s, 'utf8'), dom.getInternalVMContext(), { filename: s });
  const { document } = window;
  const $ = (selector: string): any => document.querySelector(selector);
  return {
    window,
    document,
    sent,
    kept,
    errors,
    $,
    all: (selector: string): any[] => [...document.querySelectorAll(selector)],
    text: (selector: string): string => $(selector)?.textContent ?? '',
    click: (selector: string) => $(selector).click(),
    button(label: string): any {
      const b = [...document.querySelectorAll('button')].find((x: any) => x.textContent.startsWith(label));
      if (!b) throw new Error(`no button "${label}"`);
      return b;
    },
    post(...events: PanelEvent[]) {
      for (const data of events) window.dispatchEvent(new window.MessageEvent('message', { data }));
    },
    type(text: string) {
      $('#input').value = text;
      $('#input').dispatchEvent(new window.Event('input', { bubbles: true }));
    },
    key(key: string, type = 'keydown') {
      $('#input').dispatchEvent(new window.KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
    },
    close: () => window.close(),
  };
}
