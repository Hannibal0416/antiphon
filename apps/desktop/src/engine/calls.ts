import type { EngineCalls, EngineEvent } from '@antiphon/shared/desk/messages';

type Name = keyof EngineCalls;

/** Asks the main process for what only that one can do. */
export class Calls {
  private readonly waiting = new Map<number, { resolve(value: unknown): void; reject(err: Error): void }>();
  private lastId = 0;

  constructor(private readonly send: (event: Extract<EngineEvent, { type: 'call' }>) => void) {}

  call<K extends Name>(name: K, ...args: Parameters<EngineCalls[K]>): Promise<ReturnType<EngineCalls[K]>> {
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.send({ type: 'call', id, name, args });
    });
  }

  result({ id, value, error }: { id: number; value?: unknown; error?: string }): void {
    const w = this.waiting.get(id);
    this.waiting.delete(id);
    if (error !== undefined) w?.reject(new Error(error));
    else w?.resolve(value);
  }
}
