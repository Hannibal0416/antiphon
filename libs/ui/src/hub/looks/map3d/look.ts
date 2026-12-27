import './look.css';
import type { OnStage } from '../../../choirs/home';
import { make } from '../../../elements';
import type { Graph } from '../../home/graph';
import { place } from '../../home/place';
import { showFlat } from '../../steps/flat';
import type { Look, Shown } from '../look';
import { map } from '../map/look';
import { stepsPicture } from './steps';

export interface Item {
  id: string;
  name: string;
  about: string;
  state: string;
  /** For the tooltip. */
  more?: string;
  /** False if a click does nothing. */
  opens?: boolean;
}
/** What the scene shows: blocks with lines between them. */
export interface Picture {
  nodes: Item[];
  edges: { from: string; to: string; live: boolean; done?: boolean }[];
  /** Where each block goes if it is so wide. */
  place(width: number): {
    width: number;
    height: number;
    /** The middle of each block. */
    at: Map<string, { x: number; y: number }>;
    /** How high the scene is on the page. */
    view: number;
    /** Only names on the signs. */
    narrow: boolean;
    /** The most a sign may be wide. */
    sign?: number;
  };
}

export interface Choir {
  chats: OnStage[];
  isDark: boolean;
}

/** What scene.ts gives the page. It is a file of its own, because the 3D library is larger than all pages together. */
export interface Scene {
  /** The choir of the look "Two choirs", over its drawing. It takes the colors that the host has when it is drawn. */
  choirs(host: HTMLElement, first: Choir, open: (chat: number) => void): Shown<Choir>;
  /** The same for "Choir walk" and "Ink walk". */
  walk(host: HTMLElement, first: Choir, open: (chat: number) => void): Shown<Choir>;
  ink(host: HTMLElement, first: Choir, open: (chat: number) => void): Shown<Choir>;
  show(host: HTMLElement, picture: Picture, open: (id: string) => void): Shown<Picture>;
}
declare global {
  interface Window {
    antiphonMap3d?: Scene;
  }
}

let loading: Promise<Scene> | undefined;
/** Only when it is shown for the first time. */
export function scenes(): Promise<Scene> {
  return (loading ??= new Promise<Scene>((resolve, reject) => {
    const own = document.querySelector<HTMLScriptElement>('script[data-dist]');
    const script = document.createElement('script');
    script.nonce = own?.nonce ?? '';
    script.src = `${own?.dataset.dist}/map3d.js`;
    script.onload = () => (window.antiphonMap3d ? resolve(window.antiphonMap3d) : reject(new Error('its script is empty')));
    script.onerror = () => reject(new Error('its script could not be loaded'));
    document.head.append(script);
  }).catch((err) => {
    loading = undefined;
    throw err;
  }));
}

/** Shows it as soon as the 3D library is there. Where 3D doesn't work, or stops working, the flat picture is there instead. */
function showScene<T>(host: HTMLElement, first: T, toPicture: (now: T) => Picture, open: (id: string, now: T) => void, flat: (host: HTMLElement) => Shown<T>): Shown<T> {
  let now = first;
  let shown: Shown<Picture> | undefined;
  let instead: Shown<T> | undefined;
  let closed = false;
  /** Without what the scene doesn't show. */
  const seen = (now: T) => {
    const { nodes, edges } = toPicture(now);
    return JSON.stringify([nodes, edges]);
  };
  let drawn = seen(first);
  const el = make('div', '');
  const note = make('p', 'look3dNote', 'Loading the 3D map…');
  el.append(note);
  host.append(el);
  const goFlat = (why: string) => {
    if (closed || instead) return;
    shown?.close();
    shown = undefined;
    note.textContent = `This is flat, because 3D doesn't work here: ${why}.`;
    el.replaceChildren(note);
    instead = flat(el);
    instead.update(now);
  };
  // It doesn't bubble.
  el.addEventListener('webglcontextlost', () => goFlat('the graphics of this Mac stopped it'), { capture: true });
  scenes()
    .then((s) => {
      if (closed) return;
      shown = s.show(el, toPicture(now), (id) => open(id, now));
      note.remove();
    })
    .catch((err: Error) => goFlat(err.message.replace(/\.$/, '')));
  return {
    update(next) {
      now = next;
      const what = seen(next);
      if (what !== drawn) shown?.update(toPicture(next));
      drawn = what;
      instead?.update(next);
    },
    close() {
      closed = true;
      shown?.close();
      instead?.close();
      el.remove();
    },
  };
}

const homePicture = (graph: Graph): Picture => ({
  nodes: graph.nodes,
  edges: graph.edges,
  place(width) {
    const flat = place(graph, width);
    return { ...flat, narrow: flat.tall, view: Math.max(420, Math.min(620, flat.height * 1.2)) };
  },
});

/** A map in 3D, drawn with three.js. */
export const map3d: Look = {
  id: '3d',
  title: '3D',
  about: 'Can be turned, needs more power',
  picture:
    '<path d="M32 40 88 26" stroke="#fff" stroke-width="2"/><path d="m14 36 18-8 18 8-18 8zM70 20l18-8 18 8-18 8z" fill="#fff"/><path d="m14 36 18 8v12l-18-8zM70 20l18 8v12l-18-8z" fill="#8ea6ff"/><path d="m50 36-18 8v12l18-8zM106 20l-18 8v12l18-8z" fill="#c5d1ff"/>',
  show: (host, first, open) =>
    showScene(
      host,
      first,
      homePicture,
      (id, graph) => open(graph.nodes.find((n) => n.id === id)!),
      (el) => map.show(el, first, open),
    ),
  steps: (host, first, open) => showScene(host, first, stepsPicture, open, (el) => showFlat(el, first, open)),
};
