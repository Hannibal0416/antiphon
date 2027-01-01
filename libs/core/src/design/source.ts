import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Made } from './describe';
import { originals, type Original, type SourceMapFile } from './map';
import { isOwnPage } from './ownPage';

/** Where a part of a page is written. The page says where to look, so only a file of the project can come of it. */

/** The calls of a part that are followed, and the scripts that are read for all of them. */
const MOST_LINES = 6;
const MOST_SCRIPTS = 4;
/** Larger ones would hold up the app. */
const MOST_BYTES = 12_000_000;
/** An app can be somewhere in a project with several. */
const DEPTH = 3;
const MOST_FOLDERS = 1000;
/** So many files of the same name are read to find the right one. */
const MOST_SAME = 10;
/** What isn't the user's: packages, and what a tool puts around the code. */
const NOT_OWN = /(?:^|\/|_)node_modules(?:\/|_)|\/@vite\/|\/@react-refresh|\/\.vite\//;

export interface SourceFrom {
  /** The address of the page. Only its own server is asked for anything. */
  page: string;
  folder: string;
  /** As bodyOf() does. */
  read(url: string, signal: AbortSignal): Promise<string | undefined>;
}

/** Such as `src/Cart.tsx:12:5`. */
export async function sourceOf(places: Made['places'], of: SourceFrom, signal: AbortSignal): Promise<string | undefined> {
  // The project can be opened through a link, and then a server may say either name.
  const from = { ...of, folder: await fs.promises.realpath(of.folder).catch(() => of.folder) };
  const files = new ProjectFiles(from.folder, of.folder);
  const calls = places.map((p) => ('stack' in p ? linesOf(p.stack).slice(0, MOST_LINES) : []));
  const scripts = new Map<string, Promise<Map<Line, Original> | undefined>>();
  for (const [i, place] of places.entries()) {
    if ('file' in place) {
      const file = await files.named(place.file);
      if (file) return at(file, place.line, place.column);
      continue;
    }
    for (const line of calls[i]) {
      if (signal.aborted) return undefined;
      const { url } = line;
      const built = builtFile(url);
      // The name says which file it is, but the line is one after webpack changed it.
      if (!/^https?:/.test(url) && !built) {
        const file = await files.named(url);
        if (file) return file;
        continue;
      }
      if (!built && (!isSameServer(url, from.page) || NOT_OWN.test(new URL(url).pathname))) continue;
      if (!scripts.has(url)) {
        if (scripts.size >= MOST_SCRIPTS) continue;
        // All calls in one script at once, because its map can be large.
        const those = calls.flat().filter((l) => l.url === url);
        scripts.set(
          url,
          comeFrom(those, built ?? url, from, signal).catch(() => undefined),
        );
      }
      const found = (await scripts.get(url))?.get(line);
      const file = found && (await files.named(found.source, found.content));
      if (file) return at(file, found.line + 1, found.column + 1);
    }
  }
  return undefined;
}

const at = (file: string, line?: number, column?: number) => [file, ...(line ? [line, ...(column ? [column] : [])] : [])].join(':');

interface Line {
  url: string;
  line: number;
  column: number;
}

/** The calls in an error, the last one first, as Chromium writes them. */
export function linesOf(stack: string): Line[] {
  return stack.split('\n').flatMap((text) => {
    const [, url, line, column] = /(?:\(|at )((?:https?|webpack-internal|file|rsc|about):\/{2,3}[^\s]+?):(\d+):(\d+)\)?$/.exec(text.trim()) ?? [];
    return url ? [{ url, line: Number(line), column: Number(column) }] : [];
  });
}

/** One that ran on the server is a file that a tool built in the project. */
const builtFile = (url: string) => /(file:\/{3}[^?#]+)/.exec(url)?.[1];

/** Where the calls in one script were written. */
async function comeFrom(lines: Line[], url: string, from: SourceFrom, signal: AbortSignal): Promise<Map<Line, Original> | undefined> {
  const isBuilt = url.startsWith('file:');
  const read = isBuilt ? (x: string) => readBuilt(x, from.folder) : (x: string) => (isSameServer(x, from.page) ? from.read(x, signal) : Promise.resolve(undefined));
  const { map, base } = (await mapOf(url, read)) ?? {};
  if (!base) return undefined;
  // Without a map, it is as it was written, if it is a file of its own at all.
  if (!map) return isBuilt ? undefined : new Map(lines.map((l) => [l, { source: new URL(url).pathname, line: l.line - 1, column: l.column - 1 }]));
  // Others get their turn before this one, which can take a while.
  await new Promise((r) => setImmediate(r));
  if (signal.aborted) return undefined;
  const found = originals(
    map,
    lines.map((l) => ({ line: l.line - 1, column: l.column - 1 })),
  );
  return new Map(
    lines.flatMap((l, i) => {
      const o = found[i];
      return o ? [[l, { ...o, source: /^(?:\w[\w+.-]*:|\/)/.test(o.source) ? o.source : new URL(o.source, base).pathname }] as const] : [];
    }),
  );
}

const isSameServer = (url: string, page: string) => URL.canParse(url) && URL.canParse(page) && /^https?:/.test(url) && new URL(url).origin === new URL(page).origin;

/** `base` = what the names in the map count from. */
async function mapOf(url: string, read: (url: string) => Promise<string | undefined>): Promise<{ map?: SourceMapFile; base: string } | undefined> {
  const text = await read(url);
  if (text === undefined || text.length > MOST_BYTES) return undefined;
  const MARK = '//# sourceMappingURL=';
  const i = text.lastIndexOf(MARK);
  if (i < 0) return { base: url };
  const where = /^\S+/.exec(text.slice(i + MARK.length))?.[0] ?? '';
  const inside = /^data:application\/json[^,]{0,80}?(;base64)?,/.exec(where);
  const base = inside ? url : new URL(where, url).href;
  const data = inside && where.slice(inside[0].length);
  const json = data ? (inside[1] ? Buffer.from(data, 'base64').toString() : decodeURIComponent(data)) : await read(base);
  if (!json || json.length > MOST_BYTES) return undefined;
  return { map: JSON.parse(json) as SourceMapFile, base };
}

async function readBuilt(url: string, folder: string): Promise<string | undefined> {
  const name = fileURLToPath(url);
  if (!/\.(?:[cm]?js|map)$/.test(name)) return undefined;
  const file = await fs.promises.realpath(name);
  if (!file.startsWith(folder + path.sep)) return undefined;
  const { size, isFile } = await fs.promises.stat(file).then((s) => ({ size: s.size, isFile: s.isFile() }));
  return isFile && size <= MOST_BYTES ? fs.promises.readFile(file, 'utf8') : undefined;
}

/** The files of a project, by the names that servers have for them. */
export class ProjectFiles {
  private folders: Promise<{ names: string[]; isAll: boolean }> | undefined;

  constructor(
    private readonly folder: string,
    /** How the user opened it, if that is another name. */
    private readonly opened = folder,
  ) {}

  /** From the project's folder, as the agent knows it. `content` = what is in it, which tells it from others with the same name. */
  async named(name: string, content?: string): Promise<string | undefined> {
    const { folder } = this;
    const whole = decode(
      name
        .slice(0, 2000)
        .replace(/[?#].*$/s, '')
        .replace(/^file:\/\//, '')
        .replace(/^webpack:\/\/[^/]*\//, '')
        .replace(/^(?:webpack-internal|turbopack|rsc|about):\/{0,3}/, '')
        .replace(/^\([\w-]+\)\//, '')
        .replace(/^\/?\[project\]\//, '')
        .replace(/^\/@fs\//, '/')
        .replace(/^(?:\.\/)+/, ''),
    );
    const root = [folder, this.opened].find((f) => whole.startsWith(f + path.sep));
    const inside = path.posix.normalize(root ? whole.slice(root.length + 1) : whole).replace(/^\/+/, '');
    if (!inside || inside === '.' || inside.startsWith('../') || NOT_OWN.test(`/${inside}`)) return undefined;
    if (root) return (await isIn(folder, inside)) ? inside : undefined;
    // The server says /src/a.tsx for a file in its own folder, which may be only a part of the project.
    const { names, isAll } = await (this.folders ??= foldersOf(folder));
    const found: string[] = [];
    for (const at of ['', ...names]) if (await isIn(folder, at + inside)) found.push(at + inside);
    if (found.length === 1 && (isAll || found[0] === inside)) return found[0];
    if (content === undefined) return undefined;
    const same: string[] = [];
    for (const f of found.slice(0, MOST_SAME)) if (plain(await fs.promises.readFile(path.join(folder, f), 'utf8').catch(() => '')) === plain(content)) same.push(f);
    return same.length === 1 ? same[0] : undefined;
  }
}

const plain = (text: string) => text.replace(/^\uFEFF|\r/g, '');

/** The folders in a project where an app can be, each with a `/` at the end. */
async function foldersOf(folder: string): Promise<{ names: string[]; isAll: boolean }> {
  const names: string[] = [];
  let level = [''];
  for (let depth = 0; depth < DEPTH; depth++) {
    const next: string[] = [];
    for (const at of level) {
      const entries = await fs.promises.readdir(path.join(folder, at), { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
        if (names.length >= MOST_FOLDERS) return { names, isAll: false };
        names.push(`${at}${e.name}/`);
        next.push(`${at}${e.name}/`);
      }
    }
    level = next;
  }
  return { names, isAll: true };
}

function decode(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

async function isIn(folder: string, name: string): Promise<boolean> {
  try {
    const file = await fs.promises.realpath(path.join(folder, name));
    return file.startsWith(folder + path.sep) && (await fs.promises.stat(file)).isFile();
  } catch {
    return false;
  }
}

/** A script of a page of this computer. For where nothing knows more about the page, such as its cookies. */
export const readOwn: SourceFrom['read'] = async (url, signal) => {
  if (!isOwnPage(url)) return undefined;
  const answer = await new Promise<http.IncomingMessage>((resolve, reject) => {
    // A server on this computer mostly made its certificate by itself, which fetch() never takes.
    const asked = url.startsWith('https:') ? https.get(url, { signal, rejectUnauthorized: false }, resolve) : http.get(url, { signal }, resolve);
    asked.on('error', reject);
  });
  if (answer.statusCode === 200) return textOf(answer);
  answer.destroy();
  return undefined;
};

/** What a server answers. */
export const bodyOf = async (answer: Response): Promise<string | undefined> => (answer.ok && answer.body ? textOf(answer.body as unknown as AsyncIterable<Uint8Array>) : undefined);

/** Unless it is too much. It can go on for ever. */
async function textOf(body: AsyncIterable<Uint8Array>): Promise<string | undefined> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of body) {
    size += part.length;
    if (size > MOST_BYTES) return undefined;
    parts.push(part);
  }
  return Buffer.concat(parts).toString();
}
