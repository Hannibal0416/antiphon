import * as http from 'node:http';
import type { TestContext } from 'node:test';
import type { ToPhone } from '@antiphon/shared/phone/messages';
import { addMe, Mac } from '../../apps/phone/src/mac';
import { door, LOGIN, NAME } from './phone';

/** The phone's own code with the real door. Only the browser and Tailscale are pretended. */
export async function phone(t: TestContext) {
  const w = await door(t);
  const { port } = await w.turnOn();
  const net = {
    isOff: false,
    /** This often, the answer to a message is lost on its way. */ loses: 0,
    /** So long everything is on its way, in each direction. */ late: 0,
    posts: [] as string[],
    open: new Set<http.ClientRequest>(),
  };
  const pretend: Record<string, unknown> = {
    location: { host: `${NAME}:${port}`, reload: () => {} },
    document: { hidden: false, addEventListener: () => {} },
    window: { addEventListener: () => {}, setInterval: () => 0 },
    fetch: async (path: string, o: RequestInit = {}) => {
      await new Promise((r) => setTimeout(r, net.late));
      return new Promise<Response>((resolve, reject) => {
        const lost = () => reject(new TypeError('Load failed'));
        if (net.isOff) return lost();
        if (path === '/api/do') net.posts.push(o.body as string);
        const headers = { Host: `${NAME}:${port}`, Origin: `https://${NAME}:${port}`, 'Tailscale-User-Login': LOGIN, 'Sec-Fetch-Site': 'same-origin', ...(o.headers as Record<string, string>) };
        const req = http.request({ host: '127.0.0.1', port, path, method: o.method ?? 'GET', headers, agent: false }, (res) => {
          if (path === '/api/do' && net.loses-- > 0) return (res.destroy(), lost());
          const body = new ReadableStream<Uint8Array>({
            start: (c) => {
              res.on('data', (d: Buffer) => c.enqueue(new Uint8Array(d)));
              res.on('end', () => c.close());
              res.on('error', (err) => c.error(err));
            },
          });
          setTimeout(() => resolve(new Response(body, { status: res.statusCode! })), net.late);
        });
        net.open.add(req);
        req.on('close', () => net.open.delete(req));
        o.signal?.addEventListener('abort', () => req.destroy());
        req.on('error', lost);
        req.end(o.body as string | undefined);
      });
    },
  };
  const was = Object.keys(pretend).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(pretend)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const me = await addMe((await w.add()).code, 'iPhone');
  const got: ToPhone[] = [];
  const there: boolean[] = [];
  const mac = new Mac(me, { heard: (m) => void got.push(m), connected: (is) => void there.push(is) });
  t.after(() => {
    // As if it was removed, or it would try for ever.
    (mac as unknown as { end(): void }).end();
    net.isOff = true;
    for (const req of net.open) req.destroy();
    for (const [name, before] of was)
      if (before) Object.defineProperty(globalThis, name, before);
      else delete (globalThis as Record<string, unknown>)[name];
  });
  const events = () => got.flatMap((m) => (m.type === 'event' ? [m.event] : []));
  const chatNow = () => got.flatMap((m) => (m.type === 'list' ? [m.projects.flatMap((p) => p.chats)] : [])).at(-1)?.[0];
  /** A tunnel. */
  const cut = () => {
    net.isOff = true;
    for (const req of net.open) req.destroy();
  };
  return { ...w, net, mac, me, got, there, events, chatNow, cut };
}
