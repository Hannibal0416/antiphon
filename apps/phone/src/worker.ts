import type { AlertChat, PhoneAlert } from '@antiphon/shared/phone/messages';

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
  const { title, body, tag, chat } = (e.data?.json() ?? {}) as Partial<PhoneAlert>;
  // "renotify" isn't known to TypeScript: a newer one about the same chat sounds again.
  const options = { body, tag, renotify: !!tag, icon: '/icon-180.png', data: chat };
  e.waitUntil(worker.registration.showNotification(title ?? 'Antiphon', options));
});

worker.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(open(e.notification.data as AlertChat | undefined));
});

async function open(chat: AlertChat | undefined): Promise<void> {
  // The page of a chat is a page of its own, in a frame.
  const page = (await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((p) => new URL(p.url).pathname === '/');
  if (!page) return void (await worker.clients.openWindow(chat ? `/#chat=${encodeURIComponent(JSON.stringify(chat))}` : '/'));
  page.postMessage({ openChat: chat });
  await page.focus();
}
