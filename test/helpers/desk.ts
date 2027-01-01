import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { DeskCommand, DeskEvent, DeskProject, DeskState } from '@antiphon/shared/desk/messages';
import type { Style } from '@antiphon/shared/desk/style';
import { deskHtml } from '../../apps/desktop/src/main/page';

const DIST = path.resolve('dist/desktop/dist');

export const projectOf = (id: string, more: Partial<DeskProject> = {}): DeskProject => ({
  id,
  name: id,
  path: `~/work/${id}`,
  folder: `/home/me/work/${id}`,
  state: 'open',
  chats: [],
  shells: [],
  others: [],
  status: [],
  work: [],
  asks: 0,
  ...more,
});

export const STYLE: Style = { style: 'choirs', colors: 'paper', walkColors: 'violet', calm: false, scene: 'auto' };

/** The page of the window of the desktop app, with its built script, in a simulated browser. The pages in its frames stay empty. */
export function openDesk(o: { width?: number; moves?: boolean; script?: 'desk' | 'own' } = {}) {
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e: Error) => !/Not implemented|resource/.test(e.message) && errors.push(e.message));
  const dom = new JSDOM(deskHtml('x').replace(/<script[\s\S]*<\/script>/, ''), { pretendToBeVisual: true, runScripts: 'outside-only', virtualConsole, url: 'https://app.test/' });
  const { window } = dom;
  const sent: DeskCommand[] = [];
  let heard!: (event: DeskEvent) => void;
  window.antiphonApp = { send: (c: DeskCommand) => sent.push(structuredClone(c)), listen: (f: typeof heard) => (heard = f), pathOf: (file: { path: string }) => file.path };
  // Missing from the simulated browser.
  window.matchMedia = (query: string) => ({ matches: !(o.moves && /reduced-motion/.test(query)), addEventListener() {}, addListener() {}, removeListener() {} });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.requestAnimationFrame = (draw: () => void) => window.setTimeout(draw, 5);
  if (!window.crypto?.getRandomValues) Object.defineProperty(window, 'crypto', { value: globalThis.crypto });
  window.CSS = { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };
  window.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get: () => o.width ?? 0 });
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vm.runInContext(fs.readFileSync(path.join(DIST, `${o.script ?? 'desk'}.js`), 'utf8'), dom.getInternalVMContext());
  const { document } = window;
  const $ = (selector: string): any => document.querySelector(selector);
  const button = (label: string): any => {
    const b = [...document.querySelectorAll('button')].find((x: any) => x.textContent.trim().startsWith(label) || x.getAttribute('aria-label') === label);
    if (!b) throw new Error(`no button "${label}" in ${document.body.textContent}`);
    return b;
  };
  return {
    window,
    document,
    errors,
    sent,
    $,
    all: (selector: string): any[] => [...document.querySelectorAll(selector)],
    text: (selector: string): string => $(selector)?.textContent ?? '',
    button,
    press: (label: string) => button(label).click(),
    hear: (event: DeskEvent) => heard(structuredClone(event)),
    state: (state: Partial<DeskState>) =>
      heard({ type: 'state', state: { projects: [], recent: [], nearby: [], projectsFolder: '~/workspace', agents: [], laptops: [], layout: 'side', style: STYLE, ...structuredClone(state) } }),
    /** What was sent since the last time. */
    said: () => sent.splice(0),
    type(selector: string, value: string) {
      $(selector).value = value;
      $(selector).dispatchEvent(new window.Event('input', { bubbles: true }));
    },
    key: (selector: string, key: string, more: object = {}) => $(selector).dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })),
  };
}
