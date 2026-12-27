import * as fs from 'node:fs';
import { writeJson } from '@antiphon/core/live/files';

/** One JSON file of the app, which only this program changes. */
export class JsonFile<T extends object> {
  private value: T | undefined;

  /** `check` makes something usable of whatever is in the file. */
  constructor(
    private readonly file: string,
    private readonly check: (found: Record<string, unknown>) => T,
  ) {}

  get now(): T {
    return (this.value ??= this.read());
  }

  change(next: Partial<T>): void {
    this.value = { ...this.now, ...next };
    writeJson(this.file, this.value);
  }

  private read(): T {
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return this.check({});
      throw err;
    }
    try {
      const found: unknown = JSON.parse(text);
      if (found && typeof found === 'object' && !Array.isArray(found)) return this.check(found as Record<string, unknown>);
    } catch {
      // Said below.
    }
    // It is written over with the next change, so what the user had is kept next to it.
    fs.copyFileSync(this.file, `${this.file}.damaged`);
    return this.check({});
  }
}

export const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
export const texts = (x: unknown): string[] => (Array.isArray(x) ? x.filter((t): t is string => typeof t === 'string') : []);

/** What the Mac shows and doesn't run. The file itself is looked at, because a link named a.png can lead to a program. */
export function shownAsPage(file: string): string | undefined {
  try {
    const real = fs.realpathSync(file);
    return /\.(?:html?|svg|png|jpe?g|gif|webp|pdf)$/i.test(real) && fs.statSync(real).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}
