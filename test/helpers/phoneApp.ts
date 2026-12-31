import { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import type { AlertChat, FromPhone, PhoneChat, PhoneProject, RunRef, ToPhone } from '@antiphon/shared/phone/messages';

export const CHAT: PhoneChat = { window: 'w1', chat: 'c1', session: 's1', title: 'Fix the cart', agent: 'Claude', model: 'Opus', state: 'you' };
export const SHOP: PhoneProject = {
  name: 'shop',
  folder: '~/work/shop',
  window: 'w1',
  app: 'VS Code',
  chats: [CHAT, { ...CHAT, chat: 'c2', session: 's2', title: 'Other', state: '' }],
  runs: [
    { window: 'w1', id: 'r1', workflow: 'ship', title: 'Ship it', state: 'working', steps: ['Plan', 'Build'], at: 1 },
    { window: 'w1', id: 'r2', workflow: 'ship', title: 'Old', state: 'suspended' },
  ],
};
export const KEY = 'BKey';
export const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** The phone's page in a simulated browser, with a Mac that the test plays. */
export async function app(t: TestContext, { isWide = false, more = {} as Record<string, unknown>, first = undefined as AlertChat | RunRef | undefined } = {}) {
  const dom = new JSDOM('<!doctype html><html data-app="Antiphon"><body><main id="app"></main></body></html>', { url: 'https://my-mac.ts.net:47610/', pretendToBeVisual: true });
  const { window } = dom;
  const wanted = {
    window,
    document: window.document,
    history: window.history,
    location: window.location,
    localStorage: window.localStorage,
    matchMedia: (q: string) => window.matchMedia(q),
    navigator: window.navigator,
    ...more,
  };
  const was = Object.keys(wanted).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(wanted)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.scrollTo = () => {};
  window.matchMedia = (query: string) => ({ matches: isWide && query.includes('min-width') }) as MediaQueryList;
  t.after(() => {
    heard({ type: 'removed' });
    window.close();
    for (const [name, before] of was)
      if (before) Object.defineProperty(globalThis, name, before);
      else delete (globalThis as Record<string, unknown>)[name];
  });
  const { openApp } = await import('../../apps/phone/src/app');
  let heard!: (m: ToPhone) => void;
  let connected!: (is: boolean) => void;
  const did: FromPhone[] = [];
  /** What it said that the user has in front. */
  const saw: unknown[] = [];
  /** What the Mac answers, by the type of the message. */
  const answers: Record<string, () => unknown> = {};
  let removed = 0;
  openApp(
    () => removed++,
    (on) => {
      [heard, connected] = [(m) => on.heard(m), (is) => on.connected(is)];
      return { do: async (what) => (what.type === 'sees' ? void saw.push(what.what) : (did.push(what), answers[what.type]?.())) };
    },
    first,
  );
  heard({ type: 'hello', line: 'l', version: 2, mac: 'My Mac', device: 'iPhone', mayAllow: false, alerts: { key: KEY } });
  // As from the real one: it is there once something came.
  connected(true);
  heard({ type: 'list', projects: [SHOP] });
  const { document } = window;
  const $ = (q: string): any => document.querySelector(q);
  const button = (text: string): any => [...document.querySelectorAll('button')].find((b: any) => b.textContent.includes(text));
  const shown: PanelEvent[] = [];
  /** The page of the chat is there, with this in its box. */
  const types = (value: string) => Object.defineProperty($('iframe'), 'contentDocument', { value: { querySelector: () => ({ value }) }, configurable: true });
  /** The page of the chat in the frame says this. */
  const says = async (command: object) => {
    const { contentWindow } = $('iframe');
    contentWindow.postMessage = (e: PanelEvent) => shown.push(e);
    window.dispatchEvent(new window.MessageEvent('message', { data: command, origin: window.location.origin, source: contentWindow }));
    await wait();
  };
  const text = (q = 'body') => $(q)?.textContent ?? '';
  return { window, document, types, openApp, $, button, says, shown, did, saw, answers, heard, connected, text, removed: () => removed };
}
