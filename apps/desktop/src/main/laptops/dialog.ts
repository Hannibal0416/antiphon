import * as os from 'node:os';
import { GuestBook, type Shelf } from '@antiphon/core/laptops/book';
import { LaptopDoor, type LaptopDoorOptions } from '@antiphon/core/laptops/door';
import { FIRST_PORT, pairWith, portsFrom, type Reach } from '@antiphon/core/laptops/knock';
import type { GuestLines } from '@antiphon/core/laptops/lines';
import type { Hello } from '@antiphon/core/laptops/messages';
import { Pairing, withPort, type OwnKey } from '@antiphon/core/laptops/pairing';
import { Entry } from '@antiphon/core/tailnet/entry';
import { type Peer, type Tailscale, TailscaleError } from '@antiphon/core/tailnet/tailscale';
import { errMessage } from '@antiphon/core/util';
import type { DeskEvent, LaptopsView } from '@antiphon/shared/desk/messages';
import type { LaptopCommand } from '../desk';
import type { Laptops } from './laptops';

/** While the user looks at the list of their Macs. */
const LOOK_MS = 10_000;

export interface DialogHost {
  /** Where the door keeps what it needs. */
  dir: string;
  shelf: Shelf;
  /** Read from the Keychain once it is needed. */
  key(): OwnKey;
  hello(): Hello;
  mac: string;
  laptops: Laptops;
  lines: GuestLines;
  /** The names of the projects that one of them has open here. */
  projectsOf(guest: string): string[];
  stream: LaptopDoorOptions['stream'];
  /** Nothing may go on for this one. */
  removed(guest: string): void;
  tailscale: Pick<Tailscale, 'peers'>;
  reach: Reach;
  send(event: DeskEvent): void;
  changed(): void;
  /** The user wants the newer version, and said so on the other laptop. */
  startAgain(): void;
  problem(text: string): void;
}

/** Ports of our own for the tests. */
const ports = () => portsFrom(Number(process.env.ANTIPHON_LAPTOP_PORT) || FIRST_PORT);

/** What the user decides about their laptops: which ones may use this one, and which ones are used from here. */
export class LaptopDialog {
  readonly book: GuestBook;
  private readonly entry: Entry<LaptopDoor>;
  private readonly pairing: Pairing;
  private code: { code: string; until: number } | undefined;
  private isOpen = false;
  private peers: Peer[] | undefined;
  private trouble: { problem: string; solve?: string } | undefined;
  private looking: NodeJS.Timeout | undefined;
  private isDue = false;

  constructor(private readonly o: DialogHost) {
    this.book = new GuestBook(o.shelf);
    this.pairing = new Pairing({
      mac: () => o.mac,
      key: () => o.key().open,
      add: (name, key) => {
        const { id } = this.book.add(name, key);
        this.code = undefined;
        this.changed();
        return id;
      },
    });
    const window = `desktop ${process.pid} ${os.hostname()}`;
    this.entry = new Entry<LaptopDoor>({
      window,
      dir: o.dir,
      ports: ports(),
      make: (_, where) =>
        new LaptopDoor({ book: this.book, pairing: this.pairing, lines: o.lines, key: o.key().key, hello: o.hello, where, startAgain: o.startAgain, stream: o.stream, problem: o.problem }),
      // Only this app has this door.
      windows: () => [window],
      busy: (port) => `Another program on this Mac uses port ${port}, so other laptops can’t get to Antiphon. Turn this off and on again to take another port.`,
      changed: () => this.changed(),
      problem: o.problem,
      turnedOff: () => this.hideCode(),
    });
  }

  start(): void {
    this.entry.start();
  }

  /** The entry in Tailscale goes before the port does. */
  leave(): Promise<void> {
    clearInterval(this.looking);
    return this.entry.leave();
  }

  /** Others can get here now. */
  get isReady(): boolean {
    return this.entry.view().ready;
  }

  /** The names of the laptops that use this one now. */
  get usedBy(): string[] {
    const { here } = this.o.lines;
    return this.book.all.filter((g) => here.includes(g.id)).map((g) => g.name);
  }

  /** Something of it may be different now. */
  changed(): void {
    if (this.isOpen && !this.isDue) {
      this.isDue = true;
      setImmediate(() => {
        this.isDue = false;
        this.tell();
      });
    }
    this.o.changed();
  }

  async act(command: LaptopCommand): Promise<void> {
    const { o } = this;
    switch (command.type) {
      case 'laptops':
        return this.show(command.open);
      case 'loadPlaces': {
        const { laptop } = command;
        const answer = await o.laptops.ask(laptop, 'places', {}).then(
          (places) => ({ places }),
          (err: unknown) => ({ failed: errMessage(err) }),
        );
        return o.send({ type: 'places', laptop, ...answer });
      }
      case 'loadFolders': {
        const { laptop, path } = command;
        // Only a help while typing, so nothing is said if it fails.
        const { folders } = await o.laptops.ask(laptop, 'folders', { path }).catch(() => ({ folders: [] }));
        return o.send({ type: 'folders', laptop, path, folders });
      }
    }
    let failed: string | undefined;
    try {
      await this.change(command);
    } catch (err) {
      failed = errMessage(err);
    }
    this.tell(failed);
    o.changed();
  }

  private async change(command: Exclude<LaptopCommand, { type: 'laptops' | 'loadPlaces' | 'loadFolders' }>): Promise<void> {
    const { laptops, key, mac, reach } = this.o;
    switch (command.type) {
      case 'letIn':
        // Without the Keychain it can't be done, and the user should hear that now.
        if (command.on) key();
        return this.entry.turn(command.on);
      case 'laptopCode':
        if (!command.show) return this.hideCode();
        return this.newCode();
      case 'removeGuest':
        this.book.remove(command.id);
        // At once, also if the door is closed just now.
        this.o.lines.look((id) => !!this.book.get(id));
        return this.o.removed(command.id);
      case 'addLaptop': {
        const { name, code } = command;
        const there = this.peers?.find((p) => p.name === name);
        laptops.add(await pairWith({ typed: code, name, mac: there?.mac ?? name.split('.')[0], me: { name: mac, key: key().open }, ports: ports(), reach }));
        return;
      }
      case 'removeLaptop':
        return laptops.remove(command.laptop);
      case 'reachLaptop':
        return laptops.reach(command.laptop);
      case 'updateLaptop':
        return laptops.startAgain(command.laptop);
    }
  }

  private newCode(): void {
    const { url, ready } = this.entry.view();
    if (!ready || !url) throw new Error('Other laptops can’t get here yet. Try it again in a moment');
    const { code, until } = this.pairing.begin();
    this.code = { code: withPort(code, ports().indexOf(Number(new URL(url).port))), until };
  }

  private hideCode(): void {
    this.code = undefined;
    this.pairing.drop();
  }

  private show(open: boolean): void {
    clearInterval(this.looking);
    this.isOpen = open;
    if (!open) return this.hideCode();
    this.tell();
    for (const { id } of this.o.laptops.list) this.o.laptops.reach(id);
    void this.look();
    this.looking = setInterval(() => void this.look(), LOOK_MS);
    this.looking.unref();
  }

  private async look(): Promise<void> {
    try {
      this.peers = await this.o.tailscale.peers();
      this.trouble = undefined;
    } catch (err) {
      this.peers = undefined;
      this.trouble = { problem: errMessage(err), ...(err instanceof TailscaleError && err.solve && { solve: err.solve }) };
    }
    this.changed();
  }

  private tell(failed?: string): void {
    if (this.isOpen) this.o.send({ type: 'laptops', view: this.view(), ...(failed && { failed }) });
  }

  private view(): LaptopsView {
    const { lines, projectsOf, shelf, mac } = this.o;
    const { on, ready, problem, solve } = this.entry.view();
    // It can have run out, or was used.
    if (!this.pairing.hasCode) this.code = undefined;
    const known = new Set(shelf.now.others.map((k) => k.host.split(':')[0]));
    return {
      mac,
      door: { on, ready, ...(problem && { problem }), ...(solve && { solve }), ...(this.code && { code: this.code }) },
      guests: this.book.all.map(({ id, name, added, seen }) => ({ id, name, added, seen, isHere: lines.here.includes(id), projects: projectsOf(id) })),
      ...(this.peers && { peers: this.peers.filter((p) => !known.has(p.name)).map(({ name, mac: of, online }) => ({ name, mac: of, online })) }),
      ...this.trouble,
    };
  }
}
