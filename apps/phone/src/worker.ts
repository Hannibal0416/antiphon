import type { AlertChat, PhoneAlert, RunRef } from '@antiphon/shared/phone/messages';

/** What a page of a browser and a worker of it are to TypeScript can't be in one program, so this is the part that is used. */
interface Page {
  url: string;
  focus(): Promise<Page>;
  postMessage(message: unknown): void;
}
interface Events {
  push: { data: { json(): unknown } | null };
  notificationclick: { notification: Notification };
  install: object;
  activate: object;
}
interface Worker {
  addEventListener<T extends keyof Events>(type: T, heard: (e: Events[T] & { waitUntil(work: Promise<unknown>): void }) => void): void;
  registration: ServiceWorkerRegistration;
  clients: { matchAll(o: { type: 'window'; includeUncontrolled: true }): Promise<Page[]>; openWindow(url: string): Promise<unknown>; claim(): Promise<void> };
  skipWaiting(): Promise<void>;
}

const worker = globalThis as unknown as Worker;

// An update of Antiphon counts at once.
worker.addEventListener('install', () => void worker.skipWaiting());
worker.addEventListener('activate', (e) => e.waitUntil(worker.clients.claim()));

// It came from the user's Mac, encrypted for this browser. iOS wants something to be shown each time.
worker.addEventListener('push', (e) => {
  const { title, body, tag, chat, run } = (e.data?.json() ?? {}) as Partial<PhoneAlert>;
  // "renotify" isn't known to TypeScript: a newer one about the same chat sounds again.
  const options = { body, tag, renotify: !!tag, icon: '/icon-180.png', data: chat ?? run };
  e.waitUntil(worker.registration.showNotification(title ?? 'Antiphon', options));
});

worker.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(open(e.notification.data as AlertChat | RunRef | undefined));
});

async function open(it: AlertChat | RunRef | undefined): Promise<void> {
  const isRun = !!it && 'run' in it;
  // The page of a chat is a page of its own, in a frame.
  const page = (await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((p) => new URL(p.url).pathname === '/');
  if (!page) return void (await worker.clients.openWindow(it ? `/#${isRun ? 'run' : 'chat'}=${encodeURIComponent(JSON.stringify(it))}` : '/'));
  page.postMessage(isRun ? { openRun: it } : { openChat: it });
  await page.focus();
}
