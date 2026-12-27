import * as fs from 'node:fs';
import type { Watch } from '@antiphon/core/host';

/** How often to look for a folder that isn't there yet. */
const LOOK_MS = 2000;

/** `**` for any folders, `*` for any name, `{a,b}` for one of them, as in VS Code. */
export function fits(pattern: string): (file: string) => boolean {
  const text = pattern.replace(/\*\*\/|\*|\{[^}]*\}|[^*{]+/g, (part) => {
    if (part === '**/') return '(?:.*/)?';
    if (part === '*') return '[^/]*';
    if (part.startsWith('{')) return `(?:${part.slice(1, -1).split(',').map(plain).join('|')})`;
    return plain(part);
  });
  const test = new RegExp(`^${text}$`);
  return (file) => test.test(file);
}
const plain = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Calls `changed` when a file in the folder that fits is made, changed or deleted. The folder may come later, or go and come back. */
export function watchFolder(folder: string, pattern: string, changed: () => void, every = LOOK_MS): Watch {
  const isIt = fits(pattern);
  let watcher: fs.FSWatcher | undefined;
  const stop = () => {
    watcher?.close();
    watcher = undefined;
  };
  const start = () => {
    try {
      watcher = fs.watch(folder, { recursive: pattern.includes('/') }, (_, name) => {
        if (!fs.existsSync(folder)) {
          stop();
          changed();
        } else if (name === null || isIt(String(name))) changed();
      });
      watcher.on('error', stop);
      return true;
    } catch {
      return false; // it isn't there
    }
  };
  start();
  const looking = setInterval(() => !watcher && start() && changed(), every);
  looking.unref();
  return {
    dispose() {
      clearInterval(looking);
      stop();
    },
  };
}
