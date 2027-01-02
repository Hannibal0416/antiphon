import { plainName, type OtherLaptop, type Shelf } from '@antiphon/core/laptops/book';
import { Lost, sendFiles, Stopped, type Sending } from '@antiphon/core/laptops/files';
import { LaptopLink, type LinkOptions, type Reach } from '@antiphon/core/laptops/knock';
import { askForServer, NoServer, PageProxy, type PageServer } from '@antiphon/core/laptops/pages';
import type { FromLaptop, Hello, LaptopCalls, OfUser, ToLaptop } from '@antiphon/core/laptops/messages';
import type { OwnKey } from '@antiphon/core/laptops/pairing';
import { errMessage } from '@antiphon/core/util';
import type { Made } from '@antiphon/core/design/describe';
import type { Socket } from 'node:net';
import { EARS_ASK_FROM, type DeskLaptop, type EngineEvent, type ForDesk } from '@antiphon/shared/desk/messages';
import type { KeptChat } from '@antiphon/shared/panel/messages';
import type { Engine, EngineOf } from '../engines';
import { OF_USER, ofUser } from './calls';

/** So long the user waits for a laptop that is just being reached. */
const WAITS_MS = 12_000;
/** Most breaks are over by then, and nobody has to hear of them. What the user does meanwhile arrives after it. */
const GRACE_MS = 3000;

/**
 * What an engine over there may say to this app. That laptop could be taken over one day, so anything else that it sends is
 * dropped: it must not speak for the app, for another project, or change what is remembered here.
 */
const MAY = new Set<string>([
  'page',
  'question',
  'wrong',
  'questionGone',
  'changes',
  'changesGone',
  'worktree',
  'files',
  'file',
  'picture',
  'showFile',
  'shellOutput',
  'shellEnded',
  'open',
  'chats',
  'others',
  'show',
  'shells',
  'showShell',
  'statuses',
  'work',
  'agents',
  'call',
  'ears',
] satisfies (ForDesk | EngineEvent)['type'][]);

const isObject = (x: unknown): boolean => typeof x === 'object' && x !== null;
/** Lists that are kept here and looked through again and again. */
const LISTS: { [type: string]: string[] } = { chats: ['chats', 'kept'], others: ['others'], shells: ['shells'], statuses: ['status'], work: ['work'], agents: ['agents'] };
/** Nothing that would break the app here, now or later. */
function makesSense(event: Record<string, unknown>): boolean {
  // The questions of the microphone are this laptop's own.
  if (typeof event.type === 'string' && /^(?:question|questionGone|wrong)$/.test(event.type) && !(Number(event.id) < EARS_ASK_FROM)) return false;
  if (event.type === 'question' || event.type === 'changes') return isObject(event[event.type]);
  if (event.type === 'worktree') {
    const { view } = event as { view?: Record<string, unknown> };
    return isObject(view) && ['trees', 'files'].every((name) => Array.isArray(view![name]) && (view![name] as unknown[]).every(isObject));
  }
  if (event.type === 'ears') return Number.isSafeInteger(event.line) && isObject(event.command);
  return (LISTS[String(event.type)] ?? []).every((name) => Array.isArray(event[name]) && event[name].every(isObject));
}

/** What a page needs that a server over there shows, although it is seen here. */
export interface PagesThere {
  /** The only way for what the page asks `localhost` for. */
  proxy(): Promise<{ port: number; password: string }>;
  /** Why a page could not be reached the last time, in words for the user. */
  problemAt(url: string): string | undefined;
  /** Where a part of a page is written, in the project over there. */
  source(places: Made['places'], page: string): Promise<string | undefined>;
}

/** A project over there. */
export interface OpenThere extends Pick<EngineOf, 'folder' | 'firstSinger' | 'heard' | 'ended'> {
  /** As they are when it has to be opened. */
  chats(): KeptChat[];
  /** It says everything once more from here on, as after it was opened. */
  anew(): void;
  /** The connection broke, maybe only for a moment. */
  broke(): void;
}

/** What the user said or wrote, for a sentence about it. */
export const quoted = (texts: string[]): string => texts.map((t) => `“${t.length > 200 ? `${t.slice(0, 200)}…` : t}”`).join(', ');

export interface LaptopsHost {
  shelf: Shelf;
  /** Read from the Keychain once it is needed. */
  key(): OwnKey;
  hello(): Hello;
  reach: Reach;
  /** The settings of this laptop, and the language of the Mac. */
  user(): OfUser;
  /** The pages of a project, which are never those that the other laptop sends. */
  pages(): { chat: string; hub: string };
  changed(): void;
  /** What the user wrote, and what may not have arrived. */
  lost(mac: string, texts: string[]): void;
  /** That laptop said something that makes no sense. */
  problem(text: string): void;
  link?: Partial<Pick<LinkOptions, 'pace' | 'again'>>;
  grace?: number;
}

interface Other {
  link: LaptopLink;
  open: Map<string, OpenThere>;
  /** For the pages of a project, by its folder. */
  proxies: Map<string, PageProxy>;
  /** Who waits until it is known whether it can be reached. */
  waiting: (() => void)[];
  wasHere?: boolean;
  /** When it was there last. */
  lostAt?: number;
}

/** What another laptop is called here. It stays the same if its name or its port changes. */
export const idOf = ({ key }: Pick<OtherLaptop, 'key'>): string => key.x.slice(0, 16);

/** The other laptops of the user, and the projects there that are open here. A laptop is reached once it is needed. */
export class Laptops {
  private readonly others = new Map<string, Other>();

  constructor(private readonly o: LaptopsHost) {}

  private get grace(): number {
    return this.o.grace ?? GRACE_MS;
  }

  private get known(): OtherLaptop[] {
    return this.o.shelf.now.others;
  }

  has(id: string): boolean {
    return this.known.some((k) => idOf(k) === id);
  }

  macOf(id: string): string {
    return this.known.find((k) => idOf(k) === id)?.mac ?? 'another laptop';
  }

  get list(): DeskLaptop[] {
    return this.known.map((k) => {
      const link = this.others.get(idOf(k))?.link;
      const { state, why } = link ?? { state: 'away' as const, why: undefined };
      return { id: idOf(k), mac: k.mac, state, ...(why && { why }), ...(state === 'old' && link?.hello?.waits === this.o.hello().app && { canUpdate: true }) };
    });
  }

  /** Why the projects there can't be used now. Undefined if they can. */
  away(id: string): string | undefined {
    const { link, lostAt = 0 } = this.others.get(id) ?? {};
    if (link?.state === 'here' || (link?.state === 'away' && Date.now() - lostAt < this.grace)) return undefined;
    return link?.why ?? `Connecting to ${this.macOf(id)}…`;
  }

  // --------------------------------------------------------- the list

  /** One that is added again takes its old place. */
  add(other: OtherLaptop): void {
    const id = idOf(other);
    this.o.shelf.change({ others: [...this.known.filter((k) => idOf(k) !== id), other] });
    const before = this.others.get(id);
    before?.link.end();
    this.others.delete(id);
    const now = this.of(id);
    for (const [folder, project] of before?.open ?? []) now.open.set(folder, project);
    for (const [folder, proxy] of before?.proxies ?? []) now.proxies.set(folder, proxy);
    now.link.now();
    this.o.changed();
  }

  /** Its projects have to be closed before. */
  remove(id: string): void {
    const other = this.others.get(id);
    for (const folder of other?.proxies.keys() ?? []) this.noPages(other!, folder);
    other?.link.end();
    this.others.delete(id);
    this.o.shelf.change({ others: this.known.filter((k) => idOf(k) !== id) });
    this.o.changed();
  }

  // --------------------------------------------------------- one of them

  reach(id: string): void {
    this.of(id).link.now();
  }

  /** The Mac has just woken up, or has another network. */
  renew(): void {
    for (const { link } of this.others.values()) link.renew();
  }

  startAgain(id: string): void {
    this.others.get(id)?.link.startAgain();
  }

  async ask<K extends keyof LaptopCalls>(id: string, what: K, about: Parameters<LaptopCalls[K]>[0]): Promise<ReturnType<LaptopCalls[K]>> {
    const other = this.of(id);
    if (other.link.state !== 'here') {
      other.link.now();
      await this.news(other, WAITS_MS);
    }
    return other.link.ask(what, about);
  }

  /** Until more is known about it, or for so long. */
  private news({ waiting }: Other, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const go = () => {
        clearTimeout(late);
        signal?.removeEventListener('abort', go);
        resolve();
      };
      const late = setTimeout(go, ms);
      late.unref?.();
      waiting.push(go);
      signal?.addEventListener('abort', go);
    });
  }

  /** Until it is there, also if the first tries fail, or for so long. */
  private async reached(other: Other, ms: number, signal?: AbortSignal): Promise<LaptopLink> {
    const { link } = other;
    link.now();
    for (const until = Date.now() + ms; !signal?.aborted && ['away', 'connecting'].includes(link.state) && Date.now() < until;) await this.news(other, until - Date.now(), signal);
    return link;
  }

  /** Copies files of this laptop to that one, for a project there. Gives back the folder in which they are. */
  async copy(id: string, sending: Sending): Promise<string> {
    const { signal } = sending;
    try {
      // The Mac may have slept while the user looked for the file. Then the first try often comes before the network.
      const link = await this.reached(this.of(id), WAITS_MS, signal);
      return await sendFiles(await link.stream(signal), sending);
    } catch (err) {
      if (signal.aborted) throw new Stopped();
      if (err instanceof Lost) throw new Error(`the connection to ${this.macOf(id)} was lost`);
      throw err;
    }
  }

  /** For the pages of a project there, until that one is closed. */
  pages(id: string, folder: string): PagesThere {
    const { proxies } = this.of(id);
    let it = proxies.get(folder);
    if (!it) proxies.set(folder, (it = new PageProxy((server) => this.server(id, folder, server))));
    const proxy = it;
    return {
      proxy: async () => ({ port: await proxy.listen(), password: proxy.password }),
      problemAt: (url) => proxy.problemAt(url),
      source: async (places, page) => {
        const found: unknown = await this.ask(id, 'source', { folder, page, places });
        // It goes into a message of the user.
        return typeof found === 'string' && /^[^\p{Cc}]{1,1000}$/u.test(found) ? found : undefined;
      },
    };
  }

  private async server(id: string, folder: string, server: PageServer): Promise<Socket> {
    const other = this.of(id);
    const isFirst = other.link.state === 'connecting';
    // Once the user was told that it is away, a page doesn't wait for it either.
    const why = isFirst ? undefined : this.away(id);
    if (why) throw new Error(why);
    const link = await this.reached(other, isFirst ? WAITS_MS : this.grace);
    try {
      return await askForServer(await link.stream(), { folder, server });
    } catch (err) {
      throw err instanceof NoServer ? new Error(`nothing answers there on ${this.macOf(id)}. Is its server running?`) : err;
    }
  }

  private noPages({ proxies }: Other, folder: string): void {
    proxies.get(folder)?.close();
    proxies.delete(folder);
  }

  /** It opens once the laptop is there, and again whenever that one has nothing of it any more. */
  open(id: string, project: OpenThere): Engine {
    const other = this.of(id);
    const { folder } = project;
    other.open.set(folder, project);
    if (other.link.hasLine) this.begin(other, project);
    other.link.now();
    const isOpen = () => other.open.get(folder) === project || this.others.get(id)?.open.get(folder) === project;
    const say = (message: ToLaptop) => {
      const link = this.others.get(id)?.link;
      if (link?.hasLine) link.send(message);
    };
    return {
      send: (command) => isOpen() && say({ type: 'engine', folder, command }),
      leave: async () => {
        if (!isOpen()) return;
        const now = this.others.get(id)!;
        now.open.delete(folder);
        this.noPages(now, folder);
        say({ type: 'close', folder });
      },
    };
  }

  /** The user changed these here. Those that are about them go along. */
  settingsChanged(names: string[]): void {
    const changed = names.filter((n) => OF_USER.has(n));
    if (!changed.length) return;
    const settings = ofUser(this.o.user().settings);
    for (const { link, open } of this.others.values()) for (const folder of open.keys()) if (link.hasLine) link.send({ type: 'engine', folder, command: { type: 'settings', settings, changed } });
  }

  /** The app closes. What is open there goes on. */
  end(): void {
    for (const other of this.others.values()) {
      for (const folder of other.proxies.keys()) this.noPages(other, folder);
      other.link.end();
    }
  }

  private of(id: string): Other {
    const there = this.others.get(id);
    if (there) return there;
    const known = this.known.find((k) => idOf(k) === id);
    if (!known) throw new Error('That laptop is not on your list any more');
    const other: Other = {
      open: new Map(),
      proxies: new Map(),
      waiting: [],
      link: new LaptopLink({
        other: known,
        key: this.o.key().key,
        hello: this.o.hello,
        reach: this.o.reach,
        ...this.o.link,
        heard: (message) => this.heard(other, message),
        began: (lost) => this.began(other, known.mac, lost),
        changed: () => {
          const { state } = other.link;
          if (state === 'here') other.lostAt = undefined;
          else if (other.wasHere) {
            // A page with a line to its server hears that it broke, and tries again.
            for (const proxy of other.proxies.values()) proxy.cut();
            for (const project of other.open.values()) project.broke();
            other.lostAt = Date.now();
            setTimeout(() => this.o.changed(), this.grace + 50).unref?.();
          }
          other.wasHere = state === 'here';
          if (state !== 'connecting') for (const go of other.waiting.splice(0)) go();
          this.renamed(known, other.link.hello?.mac);
          this.o.changed();
        },
      }),
    };
    this.others.set(id, other);
    return other;
  }

  /** Its user gave it another name. */
  private renamed(known: OtherLaptop, said: string | undefined): void {
    if (typeof said !== 'string' || !said) return;
    // It is part of sentences of this app, such as the title of a dialog, and that laptop must not write those.
    const mac = plainName(said);
    if (mac === known.mac) return;
    known.mac = mac;
    this.o.shelf.change({ others: this.known.map((k) => (idOf(k) === idOf(known) ? { ...k, mac } : k)) });
  }

  private began(other: Other, mac: string, lost: ToLaptop[]): void {
    other.link.send({ type: 'all', folders: [...other.open.keys()] });
    for (const project of other.open.values()) this.begin(other, project);
    const texts = lost.flatMap((m) => (m.type === 'engine' && m.command.type === 'page' && m.command.command.type === 'send' ? [m.command.command.text] : []));
    if (texts.length) this.o.lost(mac, texts);
  }

  private begin({ link }: Other, project: OpenThere): void {
    const { settings, language } = this.o.user();
    link.send({ type: 'open', folder: project.folder, chats: project.chats(), firstSinger: project.firstSinger, of: { settings: ofUser(settings), language } });
    project.anew();
  }

  private heard(other: Other, message: FromLaptop): void {
    if (message.type === 'answer') return;
    const { open } = other;
    const project = open.get(message.folder);
    if (!project) return;
    if (message.type === 'ended') {
      open.delete(message.folder);
      this.noPages(other, message.folder);
      return project.ended(String(message.why));
    }
    const { event } = message;
    if (!MAY.has(event?.type)) return;
    try {
      if (!makesSense({ ...event })) throw new Error('that makes no sense');
      project.heard(event.type === 'open' ? { type: 'open', pages: this.o.pages() } : (event as Parameters<OpenThere['heard']>[0]));
    } catch (err) {
      // It must not take the whole app with it, whatever it sends.
      this.o.problem(`${event.type}: ${errMessage(err)}`);
    }
  }
}
