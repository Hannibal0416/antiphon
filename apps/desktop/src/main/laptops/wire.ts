import type { Shelf } from '@antiphon/core/laptops/book';
import type { Reach } from '@antiphon/core/laptops/knock';
import { GuestLines } from '@antiphon/core/laptops/lines';
import { LAPTOP_VERSION, type Hello } from '@antiphon/core/laptops/messages';
import type { OwnKey } from '@antiphon/core/laptops/pairing';
import type { Tailscale } from '@antiphon/core/tailnet/tailscale';
import { projectPages } from '../../pages';
import { Desk, type DeskHost } from '../desk';
import { LaptopDialog } from './dialog';
import { Guests } from './guests';
import { Laptops, type LaptopsHost } from './laptops';

export interface WireOptions {
  desk: Omit<DeskHost, 'laptops'>;
  shelf: Shelf;
  key(): OwnKey;
  /** Where the door keeps what it needs. */
  dir: string;
  version: string;
  mac: string;
  reach: Reach;
  tailscale: Pick<Tailscale, 'peers'>;
  /** Starts the app again with the version that is loaded, without a question: nobody sits here. */
  startAgain(): void;
  /** Someone works here from another laptop, so this one should stay awake for a while. */
  used(): void;
  /** Shorter times for the tests. */
  link?: LaptopsHost['link'];
  grace?: number;
  rests?: number;
}

/** The desk of the app, with the projects that are on other laptops, and those here that other laptops use. */
export function withLaptops(o: WireOptions) {
  const { settings, common, kept, log } = o.desk;
  const problem = (text: string) => log(`Other laptops: ${text}\n`);
  let waits: string | undefined;
  const hello = (): Hello => ({ app: o.version, version: LAPTOP_VERSION, mac: o.mac, ...(waits && { waits }) });
  const user = () => ({ settings: settings.all, language: common.language });
  const laptops = new Laptops({
    ...o,
    hello,
    user,
    problem,
    pages: () => projectPages({ isGuest: true, displayLanguage: settings.all.displayLanguage, language: common.language }),
    changed: () => dialog.changed(),
    lost: (mac, texts) => desk.say('error', `${mac} was away for too long. This may not have arrived there: ${texts.map((t) => `“${t.length > 200 ? `${t.slice(0, 200)}…` : t}”`).join(', ')}`),
  });
  const desk: Desk = new Desk({
    ...o.desk,
    laptops: {
      get list() {
        return laptops.list;
      },
      get usedBy() {
        return dialog.usedBy;
      },
      has: (id) => laptops.has(id),
      macOf: (id) => laptops.macOf(id),
      away: (id) => laptops.away(id),
      ask: (id, what, about) => laptops.ask(id, what, about),
      copy: (id, sending) => laptops.copy(id, sending),
      pages: (id, folder) => laptops.pages(id, folder),
      open: (id, project) => laptops.open(id, project),
      settingsChanged: (names) => laptops.settingsChanged(names),
      act: (command) => dialog.act(command),
    },
  });
  const guests: Guests = new Guests({
    engines: desk.engines,
    folders: desk.folders,
    settings,
    here: () => lines.here,
    open: () => desk.openHere,
    recent: () => kept.now.recent,
    calls: o.desk.calls as ConstructorParameters<typeof Guests>[0]['calls'],
    set: (name, value) => desk.set(name, value),
    changed: () => dialog.changed(),
    used: o.used,
    log,
    rests: o.rests,
  });
  const lines: GuestLines = new GuestLines(guests);
  const dialog: LaptopDialog = new LaptopDialog({
    ...o,
    hello,
    laptops,
    lines,
    // Without a newer version, it would only stop what works here.
    startAgain: () => waits && o.startAgain(),
    projectsOf: (id) => guests.projectsOf(id),
    stream: (guest, socket) => guests.stream(guest, socket),
    removed: (id) => guests.removed(id),
    send: (event) => o.desk.send(event),
    changed: () => desk.changed(),
    problem,
  });
  return {
    desk,
    guests,
    laptops,
    dialog,
    /** What would stop if the app was closed now. */
    get working(): string[] {
      return [...desk.working, ...guests.working];
    },
    /** A newer version is loaded. */
    updated(version: string): void {
      waits = version;
      desk.updated(version);
    },
    /** The app closes. What is open on other laptops goes on there. */
    async leaveAll(): Promise<void> {
      const all = Promise.all([desk.leaveAll(), guests.leaveAll(), dialog.leave()]);
      laptops.end();
      await all;
    },
  };
}
