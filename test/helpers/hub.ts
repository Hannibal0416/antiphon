import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import { hubHtml } from '@antiphon/core/hub/html';
import type { Api, Handlers, HubEvent, HubRequest, TabId } from '@antiphon/shared/hub/messages';
import { BUILT } from './built';

/** What few tests are about. */
const USUAL: Partial<Handlers<Api>> = { 'remote.read': () => ({ screenshots: false }), 'phone.read': () => ({ on: false, ready: false, hasCode: false, devices: [] }), 'chats.list': () => [] };

/** The real hub page with its built script, in a simulated browser. `handlers` stand in for the extension. */
export async function openHub(tab: TabId, handlers: Partial<Handlers<Api>>) {
  const html = hubHtml({ css: [], script: '', dist: '', cspSource: '', nonce: '' }).replace(/<script[\s\S]*<\/script>/, '');
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e: Error) => errors.push(e.message));
  const dom = new JSDOM(html, { runScripts: 'outside-only', virtualConsole, pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  /** Every request the page made, with its arguments. */
  const calls: { name: string; args: any[] }[] = [];
  const post = (data: HubEvent) => window.dispatchEvent(new window.MessageEvent('message', { data }));
  const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));
  window.acquireVsCodeApi = () => ({
    async postMessage(raw: HubRequest) {
      const m = structuredClone(raw);
      if (m.type === 'ready') return void setTimeout(() => post({ type: 'show', tab }));
      if (m.type === 'at') return;
      calls.push({ name: m.name, args: m.args });
      const run = (handlers[m.name] ?? USUAL[m.name]) as ((...args: unknown[]) => unknown) | undefined;
      try {
        if (!run) throw new Error(`the test has no answer for ${m.name}`);
        const value = await run(...m.args);
        post({ type: 'result', id: m.id, value: structuredClone(value) });
      } catch (err) {
        post({ type: 'result', id: m.id, error: (err as Error).message });
      }
    },
  });
  // Missing from the simulated browser.
  window.CSS = { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };
  window.ResizeObserver = window.IntersectionObserver = class {
    observe() {}
    disconnect() {}
  };
  window.structuredClone = structuredClone;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event('close'));
  };
  vm.runInContext(fs.readFileSync(path.join(BUILT, 'dist/hub.js'), 'utf8'), dom.getInternalVMContext());
  await settle(10);
  const $ = (selector: string): any => document.querySelector(selector);
  return {
    window,
    document,
    calls,
    errors,
    post,
    /** Waits for answers to arrive and be drawn. */
    settle,
    $,
    all: (selector: string): any[] => [...document.querySelectorAll(selector)],
    text: (selector: string): string => $(selector)?.textContent ?? '',
    button(label: string): any {
      const b = [...document.querySelectorAll('button')].find((x: any) => x.textContent.trim().startsWith(label));
      if (!b) throw new Error(`no button "${label}"`);
      return b;
    },
    /** Types into a field, or picks an option of a select. */
    fill(selector: string, value: string) {
      const el = $(selector);
      el.value = value;
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
      el.dispatchEvent(new window.Event('change', { bubbles: true }));
    },
    close: () => window.close(),
  };
}
