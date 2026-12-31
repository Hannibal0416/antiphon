import { contextBridge, ipcRenderer } from 'electron';

// Runs in each frame of a page that is locked in (main/sealed.ts), before anything of the page does. The page itself
// can't reach what is here.

/** Not everything that a page can do has a rule in its headers. */
function takeAway(): void {
  const all = window as unknown as Record<string, unknown>;
  // Looks up the names of servers that the page makes up, whatever the rules say. A name can hold what the page knows.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceTransport']) {
    delete all[name];
    Object.defineProperty(all, name, { value: undefined, writable: false, configurable: false });
  }
  // One click would be enough to put a command into the clipboard that the user then pastes somewhere.
  Object.defineProperty(Document.prototype, 'execCommand', { value: () => false, writable: false, configurable: false });
}
contextBridge.executeInMainWorld({ func: takeAway });

// The Tab key goes round in the page, so there has to be a way out of it.
window.addEventListener(
  'keydown',
  (e) => {
    if (!e.isTrusted || e.isComposing || !(e.key === 'F6' || (e.key === 'Escape' && e.shiftKey))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    ipcRenderer.send('left');
  },
  true,
);

/** For the note below the page. */
const MOST_HOSTS = 5;
const SAYS_MS = 200;

if (process.isMainFrame) {
  const misses = new Set<string>();
  window.addEventListener(
    'securitypolicyviolation',
    (e) => {
      const [, host] = /^(?:https?|wss?):\/\/([^/?#@]+)/i.exec(e.blockedURI) ?? [];
      if (!e.isTrusted || !host || host.length > 80 || misses.has(host) || misses.size >= MOST_HOSTS) return;
      misses.add(host);
      ipcRenderer.send('misses', [...misses]);
    },
    true,
  );
  let timer: number | undefined;
  window.addEventListener(
    'scroll',
    (e) => {
      if (e.target !== document) return;
      timer ??= window.setTimeout(() => {
        timer = undefined;
        ipcRenderer.send('at', [Math.round(scrollX), Math.round(scrollY)]);
      }, SAYS_MS);
    },
    true,
  );
  // Where the user was before it was loaded again: at once, and when all of its pictures are there, unless somebody went somewhere else.
  let [x, y] = [0, 0];
  const go = (to: [number, number]) => {
    if (scrollX !== x || scrollY !== y) return;
    window.scrollTo({ left: to[0], top: to[1], behavior: 'instant' });
    [x, y] = [scrollX, scrollY];
  };
  ipcRenderer.on('to', (_, to: [number, number]) => go(to));
}
