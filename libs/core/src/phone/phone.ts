import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import type { PhoneCode, PhoneDevice, PhoneView } from '@antiphon/shared/phone/api';
import type { PhoneProject, PhoneRun } from '@antiphon/shared/phone/messages';
import { host } from '../host';
import { readJson, sharedDir, writeJson } from '../live/files';
import { OwnerLease } from '../live/lease';
import { appOf, projectName, type LiveWindow } from '../live/registry';
import { isSameFolder } from '../projects';
import { errMessage, sleep, tilde } from '../util';
import { Devices } from './devices';
import { PhoneDoor } from './door';
import { Tailscale, TailscaleError, type Tailnet } from './tailscale';

/** The first of these that is free. It stays the same, because the page on the phone's Home Screen has it in its address. */
const PORTS = Array.from({ length: 10 }, (_, i) => 47610 + i);
const TICK_MS = 2000;
/** How often it looks whether Tailscale is still there. */
const CHECK_MS = 60_000;
/** A new window has this long to say that Antiphon runs in it. */
const OPENS_MS = 60_000;

/** What the window with the door tells the others. */
interface Said {
  window: string;
  url?: string;
  problem?: string;
  solve?: string;
}

export interface PhoneOptions {
  window: string;
  mac: string;
  /** The files of the page. */
  files(): string;
  windows(): LiveWindow[];
  makeProject(name: string): { folder: string };
  openFolder(folder: string): Promise<void>;
  added(device: PhoneDevice): void;
  /** For the settings page. */
  changed(): void;
  problem(text: string): void;
}

/**
 * The user's phone and this Mac. Off until the user turns it on. Then one window has the door for all of them, by the same
 * kind of lease as for the Telegram bot, and passes what a phone does on to the window that has the chat.
 */
export class Phone {
  readonly devices: Devices;
  private readonly dir = sharedDir('phone');
  private readonly lease: OwnerLease;
  private readonly tailscale = new Tailscale();
  private door: PhoneDoor | undefined;
  private net: Tailnet | undefined;
  private port: number | undefined;
  private isLeasing = false;
  private isTicking = false;
  private isOver = false;
  private checkedAt = 0;
  private said = '';
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly o: PhoneOptions) {
    this.devices = new Devices(this.dir);
    this.lease = new OwnerLease(path.join(this.dir, 'owner'), o.window, { changed: () => void this.tick() });
  }

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  dispose(): void {
    this.isOver = true;
    clearInterval(this.timer);
    this.lease.release();
    void this.shut();
  }

  // --------------------------------------------------------- for the user

  view(): PhoneView {
    const on = this.wanted !== undefined;
    const devices = this.devices.list();
    if (!on) return { on, ready: false, devices };
    const said = readJson<Said>(this.saidFile);
    const isThere = !!said && said.window === this.lease.current()?.window && this.o.windows().some((w) => w.id === said.window);
    if (!isThere) return { on, ready: false, devices };
    const { url, problem, solve } = said;
    return { on, ready: !!url && !problem, ...(url && { url }), ...(problem && { problem }), ...(solve && { solve }), devices };
  }

  async turn(on: boolean): Promise<PhoneView> {
    if (on) await this.turnOn();
    else await this.turnOff();
    await this.tick();
    this.o.changed();
    return this.view();
  }

  private async turnOn(): Promise<void> {
    if (this.wanted !== undefined) return;
    const { name } = await this.tailscale.status();
    for (const port of PORTS) {
      const there = await this.tailscale.at(name, port);
      if (there === 'other' || !(await isFree(port))) continue;
      if (there !== 'ours') await this.tailscale.open(port);
      if ((await this.tailscale.at(name, port)) !== 'ours') throw new Error('Tailscale did not take the address. Look at “tailscale serve status” in a terminal');
      return writeJson(this.wantedFile, { port });
    }
    throw new Error(`The ports ${PORTS[0]} to ${PORTS.at(-1)} are all in use on this Mac`);
  }

  private async turnOff(): Promise<void> {
    const port = this.wanted;
    this.devices.dropCode();
    fs.rmSync(this.wantedFile, { force: true });
    if (port === undefined) return;
    await this.tailscale.close(port).catch((err: unknown) => this.o.problem(`Tailscale still has the address of the door: ${errMessage(err)}`));
  }

  add(): PhoneCode {
    const { ready, url, problem } = this.view();
    if (!ready || !url) throw new Error(problem ?? 'The door is just opening. Try again in a moment');
    const { code, until } = this.devices.newCode();
    return { code, until, url: `${url}#${code}` };
  }

  allow(id: string, on: boolean): void {
    this.devices.allow(id, on);
    this.told();
  }

  remove(id: string): void {
    this.devices.remove(id);
    this.told();
  }

  /** A phone that was removed must be out at once. In another window it takes a second. */
  private told(): void {
    this.door?.look();
    this.o.changed();
  }

  // --------------------------------------------------------- the door

  private get wantedFile(): string {
    return path.join(this.dir, 'door.json');
  }

  private get saidFile(): string {
    return path.join(this.dir, 'said.json');
  }

  /** The port, if the user turned it on. */
  private get wanted(): number | undefined {
    const port = readJson<{ port?: number }>(this.wantedFile)?.port;
    return Number.isInteger(port) && PORTS.includes(port!) ? port : undefined;
  }

  private async tick(): Promise<void> {
    if (this.isTicking || this.isOver) return;
    this.isTicking = true;
    try {
      const port = this.wanted;
      if (port !== undefined && !this.isLeasing) {
        this.isLeasing = true;
        this.lease.start();
      } else if (port === undefined && this.isLeasing) {
        this.isLeasing = false;
        this.lease.release();
      }
      if (port === undefined || !this.lease.isOwner || (this.door && this.port !== port)) await this.shut();
      if (port !== undefined && this.lease.isOwner) await this.hold(port);
    } catch (err) {
      this.o.problem(errMessage(err));
    } finally {
      this.isTicking = false;
    }
  }

  private async hold(port: number): Promise<void> {
    if (!this.door || Date.now() - this.checkedAt > CHECK_MS) {
      try {
        await this.check(port);
        this.checkedAt = Date.now();
      } catch (err) {
        return this.say({ problem: errMessage(err), ...(err instanceof TailscaleError && err.solve && { solve: err.solve }) });
      }
    }
    // It can take a while, and meanwhile another window can have it, or the user turned it off.
    if (this.door || this.isOver || !this.lease.isOwner || this.wanted !== port) return;
    const door = new PhoneDoor({
      devices: this.devices,
      desk: { mac: this.o.mac, windows: () => this.o.windows(), projects: () => this.projects(), openProject: (name) => this.openProject(name) },
      files: this.o.files(),
      where: () => this.net && { host: `${this.net.name}:${port}`, login: this.net.login },
      added: (device) => {
        this.o.added(device);
        this.o.changed();
      },
      problem: (text) => this.o.problem(text),
    });
    try {
      await door.listen(port);
    } catch (err) {
      await door.close();
      // The window that had it is just closing.
      return this.say({ problem: `Port ${port} of this Mac is in use (${errMessage(err)}). Antiphon tries again` });
    }
    if (this.isOver) return door.close();
    this.door = door;
    this.port = port;
    this.say({ url: `https://${this.net!.name}:${port}/` });
  }

  /** Whether phones can get here, and only phones. */
  private async check(port: number): Promise<void> {
    const net = await this.tailscale.status();
    if ((await this.tailscale.at(net.name, port)) !== 'ours') throw new Error('Tailscale doesn’t lead to Antiphon any more. Turn this off and on again');
    if (await this.tailscale.isPublic(net.name, port)) {
      await this.shut();
      throw new Error(`Port ${port} is open to the whole internet with Tailscale Funnel, so Antiphon doesn’t answer there. Turn Funnel off for it`);
    }
    this.net = net;
    if (this.door) this.say({ url: `https://${net.name}:${port}/` });
  }

  private async shut(): Promise<void> {
    const { door } = this;
    this.door = this.port = this.net = undefined;
    this.said = '';
    await door?.close();
  }

  private say(what: Omit<Said, 'window'>): void {
    const text = JSON.stringify({ window: this.o.window, ...what } satisfies Said);
    if (text === this.said) return;
    this.said = text;
    writeJson(this.saidFile, JSON.parse(text));
    this.o.changed();
  }

  // --------------------------------------------------------- what is there

  private projects(): PhoneProject[] {
    const windows = this.o.windows().filter((w) => w.door);
    const all: { folder: string; windows: LiveWindow[] }[] = [];
    for (const w of windows) {
      const same = all.find((p) => (w.folder ? isSameFolder(p.folder, w.folder) : !p.folder));
      if (same) same.windows.push(w);
      else all.push({ folder: w.folder, windows: [w] });
    }
    return all.map(({ folder, windows: here }): PhoneProject => {
      const latest = here.reduce((a, b) => ((b.used ?? 0) > (a.used ?? 0) ? b : a));
      return {
        name: projectName(folder) || 'No project',
        folder: tilde(folder),
        window: latest.id,
        app: appOf(latest),
        chats: here.flatMap((w) =>
          w.chats
            .filter((c) => c.session || c.busy || c.waiting)
            .map((c) => ({ window: w.id, chat: c.id, ...(c.session && { session: c.session }), title: c.title, agent: c.agent, model: c.model, state: c.waiting ? 'you' : c.busy ? 'live' : '' })),
        ),
        runs: runsOf(here, latest),
      };
    });
  }

  private windowWith(folder: string): string | undefined {
    return this.o.windows().find((w) => w.door && isSameFolder(w.folder, folder))?.id;
  }

  /** An app starts Antiphon only in a folder that the user trusts, and only they can say that, at the Mac. */
  private async openProject(name: string): Promise<string> {
    const { folder } = this.o.makeProject(name);
    let window = this.windowWith(folder);
    if (window) return window;
    await Promise.race([this.o.openFolder(folder), sleep(OPENS_MS)]);
    for (const end = Date.now() + OPENS_MS; !(window = this.windowWith(folder)) && Date.now() < end && !this.isOver;) await sleep(TICK_MS / 4);
    if (window) return window;
    const shown = tilde(folder);
    const [why, ...todo] = host().app.notTrusted(shown.slice(0, shown.lastIndexOf('/')) || '/');
    throw new Error([`${shown} is there, but Antiphon doesn’t run in its window yet. ${why}`, ...todo].join('\n'));
  }
}

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

/** Two windows of a project both list the runs that can be resumed. The one that works on it counts, or else the one that was used last. */
function runsOf(windows: LiveWindow[], latest: LiveWindow): PhoneRun[] {
  const all = new Map<string, PhoneRun>();
  for (const w of [latest, ...windows.filter((x) => x !== latest)])
    for (const r of w.runs) {
      if (all.has(r.id) && !r.steps) continue;
      all.set(r.id, { window: w.id, id: r.id, workflow: r.workflow, title: r.title, state: r.state, ...(r.steps && { steps: r.steps, at: r.at }) });
    }
  return [...all.values()];
}
