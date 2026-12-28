import * as os from 'node:os';
import type { Messenger, MessengerId } from '@antiphon/shared/messengers/api';
import { RemoteDesk, type DeskChat, type DeskHost } from '../remote/desk';
import { LedgerFile } from '../remote/ledger';
import { RemotePlace } from '../remote/place';
import { RemoteRouter } from '../remote/router';
import { isSameFolder } from '../projects';
import { errMessage } from '../util';
import { statusNow } from '../remote/statusPicture';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import { readJson, sharedDir } from './files';
import { BotOwners, OwnerLease } from './lease';
import { Claims, StartedWork } from './claims';
import { BEAT_MS, LiveRegistry, projectName, REMOTE_VERSION, type LiveAsk, type LiveRun, type LiveSchedule } from './registry';

/** How often a window looks for what is for it, and the router at the remote chat. */
const EVERY_MS = 3000;
/** How often a window checks again that it can reach the remote chat's messenger. */
const REACH_MS = 60_000;
/** A problem of one kind is told at most this often. */
const TELL_EVERY_MS = 10 * 60_000;

export interface HereOptions {
  id: string;
  app: string;
  /** Where other windows can show the chats of this one. */
  door?: string;
  folder: string;
  owners: BotOwners;
  chats(): DeskChat[];
  newChat(): DeskChat;
  reopen: DeskHost['reopen'];
  makeProject: DeskHost['makeProject'];
  openProject: DeskHost['openProject'];
  /** The window as it looks now. Only asked if the user allowed that for the remote chat. */
  screenshot: DeskHost['screenshot'];
  answered: DeskHost['answered'];
  /** When the user was in this window last. */
  used(): number;
  messenger(on: MessengerId): Promise<Messenger>;
  /** What this window's runs and chats ask in messengers now. */
  waiting(): LiveAsk[];
  runs(): { runs: LiveRun[]; ended: Record<string, string> };
  assistants(): string[];
  schedules(): LiveSchedule[];
  schedulesWrong?(): string | undefined;
  /** The channels whose messages start its workflows. */
  work?(): { on: MessengerId; channel: string }[];
  ask: DeskHost['ask'];
  resume: DeskHost['resume'];
  runSchedule: DeskHost['runSchedule'];
  /** The Telegram bot if it is connected: its id, which names its lease, and its name. */
  telegram(): Promise<{ id: string; name: string } | undefined>;
  /** The owner of the bot reads it for all windows. */
  pump(): Promise<void>;
  /** Whether this window can use the messenger: each VS Code install keeps its own sign-in. */
  canReach(on: MessengerId): Promise<boolean>;
  problem(text: string): void;
}

/**
 * This window's part in what all windows on the Mac share: its live file, what is for it in the ledger of the remote chat, the remote chat, and reading the
 * Telegram bot when it owns it. Each part is in its own file; this only starts them and ties them together.
 */
export class Here {
  readonly registry: LiveRegistry;
  readonly claims = new Claims(sharedDir('live', 'claims'));
  readonly started = new StartedWork(sharedDir('live', 'started'));
  readonly remote = new RemotePlace(sharedDir('remote', 'chat.json'), sharedDir('remote', 'place.json'));
  readonly desk: RemoteDesk;
  private readonly router: RemoteRouter;
  private readonly routerLease: OwnerLease;
  private timer: NodeJS.Timeout | undefined;
  private leaseTimer: NodeJS.Timeout | undefined;
  /** A tick that still runs, as a slow messenger can take longer than the next one. */
  private ticking = false;
  /** Whether this window may read the remote chat, by its own sign-in to the messenger. Checked now and then. */
  private reach: { on?: MessengerId; ok: boolean; at: number } = { ok: false, at: 0 };
  /** So a problem that comes and goes is told once in a while, not every few seconds. */
  private readonly told = new Told(TELL_EVERY_MS);

  constructor(private readonly o: HereOptions) {
    this.registry = new LiveRegistry(sharedDir('live'), { id: o.id, app: o.app, door: o.door }, () => ({
      folder: o.folder,
      project: projectName(o.folder),
      chats: this.desk.chats(),
      ...safe(() => o.runs(), { runs: [], ended: {} }),
      asks: safe(() => o.waiting(), []),
      assistants: safe(() => o.assistants(), []),
      schedules: safe(() => o.schedules(), []),
      schedulesWrong: safe(() => o.schedulesWrong?.(), undefined),
      used: o.used(),
      work: safe(() => o.work?.() ?? [], []),
    }));
    const ledger = new LedgerFile(sharedDir('remote', 'ledger'));
    this.desk = new RemoteDesk({
      project: projectName(o.folder),
      window: o.id,
      chats: o.chats,
      folder: o.folder,
      newChat: o.newChat,
      reopen: o.reopen,
      makeProject: o.makeProject,
      openProject: o.openProject,
      // One that was not reloaded after an update takes no letters.
      windowWith: (folder) => this.registry.list().find((w) => (w.remote ?? 1) >= REMOTE_VERSION && isSameFolder(w.folder, folder))?.id,
      answered: o.answered,
      ledger,
      screenshot: async () =>
        this.remote.screenshots ? o.screenshot() : { text: 'Screenshots are off. At the Mac, turn on “Allow screenshots” next to this chat on the Connectors page. /status still works.' },
      messenger: o.messenger,
      ask: o.ask,
      resume: o.resume,
      runSchedule: o.runSchedule,
      place: () => this.remote.read(),
      problem: o.problem,
      changed: () => this.registry.beat(),
    });
    this.router = new RemoteRouter(ledger, {
      place: () => this.remote.read(),
      since: () => this.remote.since,
      doneBefore: (p) => {
        const old = readJson<{ place?: string; done?: string[] }>(sharedDir('remote', 'state.json'));
        return old?.place === `${p.on}:${p.channel}:${p.person}` && Array.isArray(old.done) ? old.done : [];
      },
      messenger: (p) => o.messenger(p.on),
      windows: () => this.registry.list(),
      mac: macName(),
      status: (windows) => statusNow(windows, macName(), (text) => this.problem(text)),
      bot: async () => (this.remote.read()?.on === 'telegram' ? (await o.telegram())?.name : undefined),
      stillOwner: () => this.routerLease.isOwner,
      problem: (text) => this.problem(text),
    });
    this.routerLease = new OwnerLease(sharedDir('remote', 'owner'), o.id);
  }

  start(): void {
    this.registry.start();
    this.timer = setInterval(() => void this.tick(), EVERY_MS);
    this.timer.unref?.();
    // The router's heartbeat has a timer of its own, so that a slow poll of Telegram can't make its lease look old.
    this.leaseTimer = setInterval(() => this.leaseTick(), BEAT_MS);
    this.leaseTimer.unref?.();
  }

  /** Only a window that can reach the remote chat's messenger takes part. One that can't gives the lease back. */
  private leaseTick(): void {
    const place = this.remote.read();
    if (place && this.reach.on === place.on && this.reach.ok) this.routerLease.tick();
    else if (this.routerLease.isOwner) this.routerLease.release();
  }

  /** Questions that wait in the other windows. */
  elsewhere(): LiveAsk[] {
    return this.registry.others().flatMap((w) => w.asks);
  }

  isRemote(on: MessengerId, channel: string): boolean {
    const p = this.remote.read();
    return p?.on === on && p.channel === channel;
  }

  chatPlace(c: Parameters<RemoteDesk['placeOf']>[0]): AskPlace | undefined {
    return this.desk.placeOf(c);
  }

  isPicked(c: Parameters<RemoteDesk['placeOf']>[0]): boolean {
    return this.desk.isPicked(c);
  }

  chatId(c: Parameters<RemoteDesk['placeOf']>[0]): string | undefined {
    return this.desk.chatId(c);
  }

  /** The other project whose workflow is started by this channel, if a window has it open. */
  workElsewhere(on: MessengerId, channel: string): string | undefined {
    return this.registry.others().find((w) => w.folder !== this.o.folder && w.work?.some((x) => x.on === on && x.channel === channel))?.project;
  }

  /** Another window of this app has another folder of the same name, so their titles are the same. */
  hasTwin(): boolean {
    const mine = projectName(this.o.folder);
    return this.registry.others().some((w) => w.app === this.o.app && w.folder !== this.o.folder && w.project === mine);
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      this.desk.collect();
      this.desk.tick();
      await this.pump();
      const place = this.remote.read();
      if (!place) return;
      if (this.reach.on !== place.on || Date.now() - this.reach.at > REACH_MS) {
        this.reach = { on: place.on, ok: await this.o.canReach(place.on).catch(() => false), at: Date.now() };
        // At once the first time, rather than after the next beat.
        this.leaseTick();
      }
      if (this.routerLease.isOwner) await this.router.tick();
    } finally {
      this.ticking = false;
    }
  }

  /** The owner of the Telegram bot reads it when another window or the remote chat may need it. */
  private async pump(): Promise<void> {
    try {
      const bot = await this.o.telegram();
      if (!bot || !this.o.owners.isOwner(bot.id)) return;
      if (!this.registry.others().length && this.remote.read()?.on !== 'telegram') return;
      await this.o.pump();
    } catch (err) {
      this.problem(`Telegram: ${errMessage(err)}`);
    }
  }

  private problem(text: string): void {
    if (this.told.first(text)) this.o.problem(text);
  }

  /** Before the chats of a closing window are stopped, as what they were asked from outside is told by another window. */
  leave(): void {
    this.desk.dispose();
  }

  dispose(): void {
    this.leave();
    clearInterval(this.timer);
    clearInterval(this.leaseTimer);
    this.routerLease.release();
    this.o.owners.dispose();
    this.registry.dispose();
  }
}

/**
 * Whether a problem is new, or was last told a while ago. The same problem with other numbers in it, as a time or a
 * count, is the same problem; another error of the same part is not, so that it is not hidden.
 */
export class Told {
  private readonly last = new Map<string, number>();
  constructor(
    private readonly every: number,
    private readonly now = Date.now,
  ) {}

  first(text: string): boolean {
    const kind = text.replace(/\d+(?:\.\d+)?/g, '#');
    const at = this.now();
    if (at - (this.last.get(kind) ?? -Infinity) < this.every) return false;
    this.last.set(kind, at);
    return true;
  }
}

function safe<T>(get: () => T, fallback: T): T {
  try {
    return get();
  } catch {
    return fallback;
  }
}

/** Such as "MacBook Pro", without ".local". */
export function macName(): string {
  return os.hostname().replace(/\.local$/i, '') || 'This Mac';
}
