import * as os from 'node:os';
import type { Messenger, MessengerId } from '../messengers/api';
import { RemoteDesk, type DeskChat, type DeskHost } from '../remote/desk';
import { RemotePlace } from '../remote/place';
import { pickChat, RemoteRouter } from '../remote/router';
import { errMessage } from '../util';
import type { AskPlace } from '../workflows/api';
import { sharedDir } from './files';
import { BotOwners, OwnerLease } from './lease';
import { Claims, WindowMail } from './mail';
import { LiveRegistry, projectName, type LiveAsk, type LiveRun, type LiveSchedule } from './registry';

/** How often a window looks at its mail, and the router at the remote chat. */
const EVERY_MS = 3000;

export interface HereOptions {
  id: string;
  app: string;
  folder: string;
  owners: BotOwners;
  chats(): DeskChat[];
  newChat(): DeskChat;
  messenger(on: MessengerId): Promise<Messenger>;
  /** What this window's runs and chats ask in messengers now. */
  waiting(): LiveAsk[];
  runs(): LiveRun[];
  assistants(): string[];
  schedules(): LiveSchedule[];
  ask: DeskHost['ask'];
  resume: DeskHost['resume'];
  runSchedule: DeskHost['runSchedule'];
  /** The Telegram bot if it is connected: its id, which names its lease, and its name. */
  telegram(): Promise<{ id: string; name: string } | undefined>;
  /** The owner of the bot reads it for all windows. */
  pump(): Promise<void>;
  problem(text: string): void;
}

/**
 * This window's part in what all windows on the Mac share: its live file, its mail, the remote chat, and reading the
 * Telegram bot when it owns it. Each part is in its own file; this only starts them and ties them together.
 */
export class Here {
  readonly registry: LiveRegistry;
  readonly claims = new Claims(sharedDir('live', 'claims'));
  readonly remote = new RemotePlace(sharedDir('remote', 'place.json'));
  readonly desk: RemoteDesk;
  private readonly mail = new WindowMail(sharedDir('live', 'mail'));
  private readonly router: RemoteRouter;
  private readonly routerLease: OwnerLease;
  private routing = false;
  private timer: NodeJS.Timeout | undefined;
  private told = '';

  constructor(private readonly o: HereOptions) {
    this.registry = new LiveRegistry(sharedDir('live'), { id: o.id, app: o.app }, () => ({
      folder: o.folder,
      project: projectName(o.folder),
      chats: this.desk.chats(),
      runs: safe(() => o.runs(), []),
      asks: safe(() => o.waiting(), []),
      assistants: safe(() => o.assistants(), []),
      schedules: safe(() => o.schedules(), []),
    }));
    this.desk = new RemoteDesk({
      project: projectName(o.folder),
      window: o.id,
      chats: o.chats,
      newChat: o.newChat,
      messenger: o.messenger,
      ask: o.ask,
      resume: o.resume,
      runSchedule: o.runSchedule,
      place: () => this.remote.read(),
      picked: (p) => pickChat(sharedDir('remote'), p),
      problem: o.problem,
      changed: () => this.registry.beat(),
    });
    this.router = new RemoteRouter(sharedDir('remote'), {
      place: () => this.remote.read(),
      messenger: (p) => o.messenger(p.on),
      windows: () => this.registry.list(),
      send: (window, letter) => this.mail.send(window, letter),
      mac: macName(),
      bot: async () => (this.remote.read()?.on === 'telegram' ? (await o.telegram())?.name : undefined),
      problem: (text) => this.problem(text),
    });
    this.routerLease = new OwnerLease(sharedDir('remote', 'owner'), o.id);
  }

  start(): void {
    this.registry.start();
    this.timer = setInterval(() => void this.tick(), EVERY_MS);
    this.timer.unref?.();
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

  private async tick(): Promise<void> {
    for (const letter of this.mail.take(this.o.id)) await this.desk.receive(letter);
    await this.pump();
    const place = this.remote.read();
    // Only a window that may route takes part: one without the remote chat leaves the lease to the others.
    if (!place || this.routing) return;
    if (!this.routerLease.tick()) return;
    this.routing = true;
    try {
      await this.router.tick();
    } finally {
      this.routing = false;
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

  /** Once for each text, not every few seconds. */
  private problem(text: string): void {
    if (text === this.told) return;
    this.told = text;
    this.o.problem(text);
  }

  dispose(): void {
    clearInterval(this.timer);
    this.routerLease.release();
    this.o.owners.dispose();
    this.registry.dispose();
    this.mail.forget(this.o.id);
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
