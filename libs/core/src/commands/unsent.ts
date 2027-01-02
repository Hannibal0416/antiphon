import type { Memory } from '../window/app';
import { giveBack } from './commentOnScreen';

const KEY = 'unsentComments';

/**
 * Comments that still waited when a window closed. At that moment nothing can be asked any more, so they are
 * kept, and offered to the user the next time. Only their text, as pictures of the screen are never stored.
 */
export class Unsent {
  constructor(private readonly memory: Memory) {}

  private get all(): string[] {
    return this.memory.recall<string[]>(KEY) ?? [];
  }

  keep(text: string): void {
    this.memory.remember(KEY, [...this.all, text]);
  }

  /** Forgets them only once the user has seen them, so they come again if the window closes before that. */
  async offer(why: string): Promise<void> {
    const shown = this.all;
    if (!shown.length) return;
    await giveBack(why, shown.join('\n'));
    // More can have come meanwhile, and another notice can have forgotten some of these.
    const left = this.all;
    for (const text of shown) if (left.includes(text)) left.splice(left.indexOf(text), 1);
    this.memory.remember(KEY, left.length ? left : undefined);
  }
}
