import type { Memory } from './app';

/** As a `vscode.Memento`. */
interface Kept {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}

const writing = new Set<PromiseLike<void>>();

/** What VS Code keeps in `kept`, each under the name that `its` gives it. */
export function memoryOf(kept: Kept, its = (key: string) => key): Memory {
  return {
    recall: <T>(key: string) => kept.get<T>(its(key)),
    remember: (key, value) => {
      const write = kept.update(its(key), value);
      writing.add(write);
      const done = () => void writing.delete(write);
      write.then(done, done);
    },
  };
}

/** Once all is written. `deactivate()` has to wait for it: VS Code doesn't know of these writes, and would end without them. */
export const written = (): Promise<unknown> => Promise.allSettled(writing);
