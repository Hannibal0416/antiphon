import type { Api, HubEvent, HubRequest, TabId } from '@antiphon/shared/hub/messages';
import { connect } from '../app';

const app = connect<HubRequest>();
const waiting = new Map<number, { resolve(value: unknown): void; reject(err: Error): void }>();
let lastId = 0;

/** Asks the extension to do something. Rejects with a message that can be shown. */
export function call<K extends keyof Api>(name: K, ...args: Parameters<Api[K]>): Promise<ReturnType<Api[K]>> {
  const id = ++lastId;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
    app.send({ type: 'call', id, name, args });
  });
}

/** Says which page is shown now. */
export const tellTab = (tab: TabId): void => app.send({ type: 'at', tab });

/** Calls `show` for everything that isn't an answer. */
export function listen(show: (event: Exclude<HubEvent, { type: 'result' }>) => void): void {
  window.addEventListener('message', (e: MessageEvent<HubEvent>) => {
    const event = e.data;
    if (event.type !== 'result') return show(event);
    const w = waiting.get(event.id);
    waiting.delete(event.id);
    if (event.error !== undefined) w?.reject(new Error(event.error));
    else w?.resolve(event.value);
  });
  app.send({ type: 'ready' });
}
