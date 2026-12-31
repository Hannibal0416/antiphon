/** The folders and files of a project, as the list next to the chats shows them. */
export interface Row {
  /** Its path in the project. */
  path: string;
  name: string;
  /** How deep it is, from 0. */
  depth: number;
  folder?: 'open' | 'closed';
}

interface Folder {
  folders: Map<string, Folder>;
  files: string[];
}

/** As the Finder does it: a9 before a10, and upper case next to lower case. */
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** A folder with more than this is slow to draw, and nobody reads so far. */
export const MOST_IN_FOLDER = 1000;
const MOST_FOUND = 200;

export class Tree {
  private readonly top: Folder = { folders: new Map(), files: [] };

  constructor(private readonly names: string[]) {
    for (const name of names) {
      const parts = name.split('/');
      const file = parts.pop()!;
      let at = this.top;
      for (const part of parts) {
        const next = at.folders.get(part) ?? { folders: new Map(), files: [] };
        at.folders.set(part, next);
        at = next;
      }
      at.files.push(file);
    }
  }

  /** What is seen while these folders are open: folders first. `left` = how many a large folder has besides. */
  rows(open: ReadonlySet<string>): (Row | { left: number; depth: number })[] {
    const rows: (Row | { left: number; depth: number })[] = [];
    const add = (folder: Folder, inside: string, depth: number) => {
      for (const name of [...folder.folders.keys()].sort(order.compare)) {
        const path = inside + name;
        const isOpen = open.has(path);
        rows.push({ path, name, depth, folder: isOpen ? 'open' : 'closed' });
        if (isOpen) add(folder.folders.get(name)!, `${path}/`, depth + 1);
      }
      const files = [...folder.files].sort(order.compare);
      for (const name of files.slice(0, MOST_IN_FOLDER)) rows.push({ path: inside + name, name, depth });
      if (files.length > MOST_IN_FOLDER) rows.push({ left: files.length - MOST_IN_FOLDER, depth });
    };
    add(this.top, '', 0);
    return rows;
  }

  /** Those whose path has all of these words. First the ones that have them in their own name, then the shorter paths. */
  find(text: string): { found: string[]; more: boolean } {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const has = (where: string) => words.every((w) => where.includes(w));
    const hits = this.names.flatMap((name) => {
      const path = name.toLowerCase();
      if (!has(path)) return [];
      return [{ name, rank: (has(path.slice(path.lastIndexOf('/') + 1)) ? 0 : 10_000) + name.length }];
    });
    hits.sort((a, b) => a.rank - b.rank || order.compare(a.name, b.name));
    return { found: hits.slice(0, MOST_FOUND).map((h) => h.name), more: hits.length > MOST_FOUND };
  }
}
