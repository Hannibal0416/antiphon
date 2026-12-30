import { Connection, unknownMethod, type Command } from './connection';

/** Starts an agent's program only to ask it something that needs no conversation, and stops it again. */
export async function briefly<T>(command: Command, cwd: string, ask: (c: Connection) => Promise<T>, wait = 30_000): Promise<T> {
  const c = new Connection({
    request: async (method) => {
      throw unknownMethod(method);
    },
    notified: () => {},
    closed: () => {},
  });
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`it didn't answer within ${wait / 1000} seconds`)), wait);
  });
  try {
    return await Promise.race([c.open(command, cwd).then(() => ask(c)), late]);
  } finally {
    clearTimeout(timer);
    void c.close();
  }
}
