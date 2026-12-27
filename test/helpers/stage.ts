import type { TestContext } from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { Mesh, Object3D } from 'three';

/** How many shapes a scene is made of. */
export function shapesOf(scene: Object3D): number {
  let n = 0;
  scene.traverse((part) => void ((part as Mesh).geometry && n++));
  return n;
}

/** A page for a 3D scene, with a clock and a graphics chip that only counts. */
export function openStage(t: TestContext) {
  const own = {
    whenRead: [] as (() => void)[],
    sized: () => {},
    seen: (_: object[]) => {},
    /** Where the camera was in the last picture. */
    seenFrom: 0,
  };
  const { window } = new JSDOM('<div id="host"></div>', { virtualConsole: new VirtualConsole(), pretendToBeVisual: true });
  const { document } = window;
  const host = document.getElementById('host');
  Object.defineProperties(host, { clientWidth: { value: 600 }, clientHeight: { value: 700 } });
  let now = 0;
  let next: ((now: number) => void) | undefined;
  const fake: Record<string, unknown> = {
    window: { matchMedia: () => ({ matches: false }) },
    document: Object.assign(document, {
      fonts: {
        status: 'loaded',
        get ready() {
          return new Promise<void>((r) => own.whenRead.push(r));
        },
      },
    }),
    getComputedStyle: () => ({ getPropertyValue: () => '#336699' }),
    devicePixelRatio: 2,
    requestAnimationFrame: (f: typeof next) => ((next = f), 1),
    cancelAnimationFrame: () => (next = undefined),
    ResizeObserver: class {
      constructor(f: () => void) {
        own.sized = f;
      }
      observe() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      constructor(f: (all: object[]) => void) {
        own.seen = f;
      }
      observe() {}
      disconnect() {}
    },
  };
  for (const [name, value] of Object.entries(fake)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : delete (globalThis as any)[name]));
  }
  t.mock.method(performance, 'now', () => now);
  const did: string[] = [];
  const canvas = Object.assign(document.createElement('canvas'), { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 700 }) as DOMRect });
  const renderer = {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render(scene: Object3D, camera: Object3D) {
      // As the real one does.
      scene.updateMatrixWorld();
      camera.updateMatrixWorld();
      did.push('picture');
      own.seenFrom = camera.position.x;
    },
    dispose: () => did.push('gone'),
    forceContextLoss() {},
  };
  /** Lets the time go on, and says how many pictures were drawn. */
  const pictures = (ms: number) => {
    did.length = 0;
    for (const end = now + ms; now < end; now += 16) {
      const f = next;
      next = undefined;
      f?.(now);
    }
    return did.length;
  };
  return Object.assign(own, { window, document, host, canvas, renderer: renderer as never, pictures });
}
