const MOST = 50;
const [DRAFTS, UNDER_WAY] = ['drafts', 'underWay'];

function read<T>(name: string, empty: T): T {
  try {
    return (JSON.parse(localStorage.getItem(name) ?? 'null') as T | null) ?? empty;
  } catch {
    return empty;
  }
}

/** Safari can refuse it, such as when the phone is full. Then it is only lost if the page ends. */
function write(name: string, value: unknown): void {
  try {
    localStorage.setItem(name, JSON.stringify(value));
  } catch {}
}

/**
 * What was typed in the chats and isn't on the Mac yet. It stays when iOS ends the page. A chat has several names, because
 * it gets its conversation with the first message: what is kept under one of them is found under each.
 */
export class Drafts {
  private isOver = false;

  of(names: string[]): string {
    const all = read<Record<string, string>>(DRAFTS, {});
    return names
      .map((name) => all[name])
      .filter(Boolean)
      .join('\n\n');
  }

  keep(names: string[], text: string): void {
    if (this.isOver) return;
    const others = Object.entries(read<Record<string, string>>(DRAFTS, {})).filter(([name]) => !names.includes(name));
    write(DRAFTS, Object.fromEntries(text.trim() ? [...others.slice(1 - MOST), [names[0], text]] : others));
  }

  add(names: string[], text: string): void {
    this.keep(names, [this.of(names), text].filter(Boolean).join('\n\n'));
  }

  /** It is on its way to the Mac until the function that this gives back is called. */
  sends(names: string[], text: string): () => void {
    if (this.isOver) return () => {};
    const id = crypto.randomUUID();
    write(UNDER_WAY, [...read<Sent[]>(UNDER_WAY, []), { id, names, text }]);
    return () =>
      write(
        UNDER_WAY,
        read<Sent[]>(UNDER_WAY, []).filter((it) => it.id !== id),
      );
  }

  /** The page was ended while something was on its way. Whether it arrived, only the chat can show. */
  recover(): boolean {
    const lost = read<Sent[]>(UNDER_WAY, []);
    for (const { names, text } of lost) this.add(names, text);
    if (lost.length) write(UNDER_WAY, []);
    return lost.length > 0;
  }

  /** The phone was removed. Nothing of the chats stays here. */
  end(): void {
    this.isOver = true;
    try {
      for (const name of [DRAFTS, UNDER_WAY]) localStorage.removeItem(name);
    } catch {}
  }
}

interface Sent {
  id: string;
  names: string[];
  text: string;
}
