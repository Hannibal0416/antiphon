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
const FIRST_PORT = 47610;
const TICK_MS = 2000;
/** How often it looks whether Tailscale is still there: soon after it began, then now and then, and after a problem. */
const CHECK = { soon: 5000, often: 60_000, again: 15_000 };
/** The window that had the door lets go of the port within this time. */
const LETS_GO_MS = 8000;
/** A new window has this long to say that Antiphon runs in it. */
const OPENS_MS = 60_000;

/** What the user wants. It stays after they turned it off, so that the port is the same the next time. */
interface Plan {
  on: boolean;
  port: number;
  /** Tailscale still has the entry, and has to be told. */
  left?: boolean;
  /** Why it is off. */
  problem?: string;
}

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
  /** The tests run many at the same time. */
  private readonly ports = Array.from({ length: 10 }, (_, i) => (Number(process.env.ANTIPHON_PHONE_PORT) || FIRST_PORT) + i);
  private readonly lease: OwnerLease;
  private readonly tailscale = new Tailscale();
  private door: PhoneDoor | undefined;
  private net: Tailnet | undefined;
  private port: number | undefined;
  private isLeasing = false;
  private isTicking = false;
  private isOver = false;
  /** When to ask Tailscale again. */
  private checkAt = 0;
  private busySince: number | undefined;
  /** Why it could not be turned on here. */
  private failure: { problem: string; solve?: string } | undefined;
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

  /**
   * The last window of the Mac takes the entry in Tailscale away with it. Otherwise another program could listen at the port
   * meanwhile, and the phone would show its page. The next window makes it again.
   */
  dispose(): void {
    this.isOver = true;
    clearInterval(this.timer);
    this.lease.release();
    void this.shut();
    const { wanted } = this;
    if (wanted !== undefined && !this.o.windows().some((w) => w.id !== this.o.window)) this.tailscale.closeSoon(wanted);
  }

  // --------------------------------------------------------- for the user

  view(): PhoneView {
    const { plan } = this;
    const on = plan?.on === true;
    const { hasCode } = this.devices;
    const base = { on, ready: false, hasCode, devices: this.devices.list() };
    if (!on) return { ...base, ...(plan?.problem && { problem: plan.problem }), ...this.failure };
    const said = readJson<Said>(this.saidFile);
    const isThere = !!said && said.window === this.lease.current()?.window && this.o.windows().some((w) => w.id === said.window);
    if (!isThere) return base;
    const { url, problem, solve } = said;
    return { ...base, ready: !!url && !problem, ...(url && { url }), ...(problem && { problem }), ...(solve && { solve }) };
  }

  /** Whatever goes wrong is in what this gives back. */
  async turn(on: boolean): Promise<PhoneView> {
    this.failure = undefined;
    this.checkAt = 0;
    try {
      if (on) await this.turnOn();
      else await this.turnOff();
    } catch (err) {
      this.failure = problemOf(err);
    }
    await this.tick();
    this.o.changed();
    return this.view();
  }

  private async turnOn(): Promise<void> {
    const { plan } = this;
    if (plan?.on) return;
    const { name } = await this.tailscale.status();
    // The page on a Home Screen has the port in its address.
    const before = plan?.port;
    for (const port of [...(before ? [before] : []), ...this.ports.filter((p) => p !== before)]) {
      const there = await this.tailscale.at(name, port);
      if (there === 'other' || !(await isFree(port, port === before && !plan?.problem ? LETS_GO_MS : 0))) continue;
      if (there !== 'ours') await this.tailscale.open(port);
      if ((await this.tailscale.at(name, port)) !== 'ours') throw new Error('Tailscale did not take the address. Look at “tailscale serve status” in a terminal');
      return this.write({ on: true, port });
    }
    throw new Error(`The ports ${this.ports[0]} to ${this.ports.at(-1)} are all in use on this Mac`);
  }

  private async turnOff(problem?: string): Promise<void> {
    const port = this.wanted;
    this.devices.dropCode();
    if (port === undefined) return;
    this.write({ on: false, port, left: true, ...(problem && { problem }) });
    await this.takeAway();
  }

  /** Tries it again later if Tailscale is off now. */
  private async takeAway(): Promise<void> {
    const { plan } = this;
    if (!plan?.left || plan.on) return;
    const { left: _, problem, ...rest } = plan;
    try {
      await this.tailscale.close(plan.port);
      // The user can have turned it on again meanwhile.
      if (this.plan?.left) this.write({ ...rest, ...(problem !== STILL_THERE && { problem }) });
    } catch (err) {
      this.o.problem(errMessage(err));
      this.checkAt = Date.now() + CHECK.often;
      if (this.plan?.left) this.write({ ...plan, problem: problem ?? STILL_THERE });
    }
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

  private get plan(): Plan | undefined {
    const plan = readJson<Plan>(this.wantedFile);
    return plan && this.ports.includes(plan.port) ? plan : undefined;
  }

  private write(plan: Plan): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeJson(this.wantedFile, plan);
  }

  /** The port, if the user turned it on. */
  private get wanted(): number | undefined {
    const { plan } = this;
    return plan?.on ? plan.port : undefined;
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
      if (port === undefined && Date.now() > this.checkAt) await this.takeAway();
    } catch (err) {
      this.o.problem(errMessage(err));
    } finally {
      this.isTicking = false;
    }
  }

  private async hold(port: number): Promise<void> {
    if (Date.now() > this.checkAt) {
      try {
        const isNew = !this.door;
        await this.check(port);
        // A window that closes at the same moment can take the entry away just after this.
        this.checkAt = Date.now() + (isNew ? CHECK.soon : CHECK.often);
      } catch (err) {
        this.checkAt = Date.now() + CHECK.again;
        return this.say(problemOf(err));
      }
    }
    // It can take a while, and meanwhile another window can have it, or the user turned it off.
    if (this.door || !this.net || this.isOver || !this.lease.isOwner || this.wanted !== port) return;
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
      return this.busy(port, err);
    }
    if (this.isOver) return door.close();
    this.busySince = undefined;
    this.door = door;
    this.port = port;
    this.say({ url: `https://${this.net.name}:${port}/` });
  }

  /** The window that had it is just closing, or another program has the port. That one could pretend to be Antiphon. */
  private async busy(port: number, err: unknown): Promise<void> {
    this.busySince ??= Date.now();
    if (Date.now() - this.busySince < LETS_GO_MS) return this.o.problem(`Port ${port}: ${errMessage(err)}`);
    this.busySince = undefined;
    await this.turnOff(
      `Another program on this Mac uses port ${port} now, so Antiphon turned this off. If you don’t know what it is, look at “lsof -i :${port}” in a terminal. When you turn it on again, Antiphon may take another port, and then you have to put it on the Home Screen of your phone again.`,
    );
    this.o.changed();
  }

  /** Whether phones can get here, and only phones. */
  private async check(port: number): Promise<void> {
    const net = await this.tailscale.status();
    const there = await this.tailscale.at(net.name, port);
    if (there === 'other') throw new Error(`Tailscale leads port ${port} to something else now. Turn this off and on again`);
    if (!there) await this.tailscale.open(port);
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
    await door?.close();
  }

  private say(what: Omit<Said, 'window'>): void {
    const said: Said = { window: this.o.window, ...what };
    if (JSON.stringify(said) === JSON.stringify(readJson(this.saidFile))) return;
    writeJson(this.saidFile, said);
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
    const end = Date.now() + OPENS_MS;
    await Promise.race([this.o.openFolder(folder), sleep(OPENS_MS)]);
    for (; !(window = this.windowWith(folder)) && Date.now() < end && !this.isOver;) await sleep(TICK_MS / 4);
    if (window) return window;
    const shown = tilde(folder);
    const [why, ...todo] = host().app.notTrusted(shown.slice(0, shown.lastIndexOf('/')) || '/');
    throw new Error([`${shown} is there, but Antiphon doesn’t run in its window yet. ${why}`, ...todo].join('\n'));
  }
}

const STILL_THERE = 'Tailscale could not be told, so its entry for Antiphon is still there. Nothing answers there now. Antiphon tries again until it is gone.';

const problemOf = (err: unknown) => ({ problem: errMessage(err), ...(err instanceof TailscaleError && err.solve && { solve: err.solve }) });

/** Waits so long for one that is just let go. */
async function isFree(port: number, wait: number): Promise<boolean> {
  for (const end = Date.now() + wait; ;) {
    const isIt = await new Promise<boolean>((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    if (isIt || Date.now() > end) return isIt;
    await sleep(200);
  }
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
