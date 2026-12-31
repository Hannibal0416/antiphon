import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import type { PhoneCode, PhoneDevice, PhoneView } from '@antiphon/shared/phone/api';
import type { PhoneProject, PhoneRun, PushAddress } from '@antiphon/shared/phone/messages';
import { host } from '../host';
import { readJson, sharedDir, writeJson } from '../live/files';
import { OwnerLease } from '../live/lease';
import { appOf, projectName, type LiveWindow } from '../live/registry';
import { pageHtml } from '../panel/html';
import { isSameFolder } from '../projects';
import { errMessage, sleep, tilde } from '../util';
import { Alerts } from './alerts';
import { Devices } from './devices';
import { PhoneDoor } from './door';
import { addressFrom } from './push';
import { Tailscale, TailscaleError, type Tailnet } from './tailscale';

/** The first of these that is free. It stays the same, because the page on the phone's Home Screen has it in its address. */
const FIRST_PORT = 47610;
const TICK_MS = 2000;
/** How often it looks whether Tailscale is still there: soon after it began, then now and then, and after a problem. */
const CHECK = { soon: 5000, often: 60_000, again: 15_000 };
/** The window that had the door lets go of the port within this time. */
const LETS_GO_MS = 6000;
/** It asks Tailscale again so often. In less time than another window waits for the port. */
const LETS_AGAIN_MS = 4000;
/** A window that closes waits so long for Tailscale. */
const LEAVES_MS = 2500;
const TRIES_MS = 60_000;
/** A new window has this long to say that Antiphon runs in it. */
const OPENS_MS = 60_000;

/** What the user wants. It stays after they turned it off, so that the port is the same the next time. */
interface Plan {
  on: boolean;
  port: number;
  /** Ports for which Tailscale can still have our entry, and has to be told. */
  left?: number[];
  /** A window tries now whether Tailscale leads to this one. If it is gone after that, the entry is left. */
  tried?: { port: number; until: number };
}

/** What the window with the door tells the others. */
interface Said {
  window: string;
  url?: string;
  problem?: string;
  solve?: string;
  /** Something else has the port. */
  isBusy?: boolean;
}

export interface PhoneOptions {
  window: string;
  mac: string;
  /** The files of the page. */
  files(): string;
  /** The script and the styles of the page of a chat, as `door.ts` serves them. */
  chatFiles(): Record<'panel.js' | 'panel.css', string>;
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
 *
 * The entry in Tailscale is there only while a window holds the port: it comes after the port is taken, and goes before it
 * is let go. Otherwise another program could take the port, and the phone would show its page as if it were Antiphon's.
 */
export class Phone {
  readonly devices: Devices;
  private readonly dir = sharedDir('phone');
  /** The tests run many at the same time. */
  private readonly ports = Array.from({ length: 10 }, (_, i) => (Number(process.env.ANTIPHON_PHONE_PORT) || FIRST_PORT) + i);
  private readonly lease: OwnerLease;
  private readonly tailscale = new Tailscale();
  private readonly alerts: Alerts;
  private door: PhoneDoor | undefined;
  private net: Tailnet | undefined;
  private port: number | undefined;
  private isLeasing = false;
  private ticking: Promise<void> | undefined;
  private isOver = false;
  private leaving: Promise<void> | undefined;
  /** When to ask Tailscale again. */
  private checkAt = 0;
  /** When to try again to take an entry away. */
  private takeAt = 0;
  /** The same for the entry of the port that this window still has. */
  private letAt = 0;
  private busySince: number | undefined;
  /** Why it could not be turned on here. */
  private failure: { problem: string; solve?: string } | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly o: PhoneOptions) {
    this.devices = new Devices(this.dir);
    this.alerts = new Alerts({ dir: this.dir, devices: this.devices, sawAt: (device, about) => this.door?.sawAt(device, about) ?? 0, problem: (text) => o.problem(text) });
    this.lease = new OwnerLease(path.join(this.dir, 'owner'), o.window, { changed: () => void this.tick() });
  }

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  /** Before the window closes: the entry goes first, then the port. The next window takes both. */
  leave(): Promise<void> {
    return (this.leaving ??= this.goAway());
  }

  private async goAway(): Promise<void> {
    this.isOver = true;
    clearInterval(this.timer);
    this.quiet();
    const gone = (async () => {
      await this.ticking;
      if (this.port !== undefined) await this.tailscale.takeOut(this.port);
      await this.alerts.quiet();
      await this.shut();
    })();
    await Promise.race([gone, sleep(LEAVES_MS)]).catch((err: unknown) => this.o.problem(errMessage(err)));
    if (this.port !== undefined) this.goNow();
    this.lease.release();
  }

  /** At once, unless it is leaving already: VS Code doesn't wait for that before it calls this. */
  dispose(): void {
    if (this.leaving) return;
    this.isOver = true;
    clearInterval(this.timer);
    this.goNow();
    this.lease.release();
  }

  private goNow(): void {
    this.quiet();
    if (this.port !== undefined) this.tailscale.closeSoon(this.port);
    void this.shut();
  }

  // --------------------------------------------------------- for the user

  view(): PhoneView {
    const { plan } = this;
    const on = plan?.on === true;
    const { hasCode } = this.devices;
    const base = { on, ready: false, hasCode, devices: this.devices.list() };
    if (!on) return { ...base, ...(plan?.left?.length && { problem: STILL_THERE }), ...this.failure };
    const said = readJson<Said>(this.saidFile);
    const isThere = !!said && said.window === this.lease.current()?.window && this.o.windows().some((w) => w.id === said.window);
    if (!isThere) return base;
    const { url, problem, solve } = said;
    return { ...base, ready: !!url && !problem, ...(url && { url }), ...(problem && { problem }), ...(solve && { solve }) };
  }

  /** Whatever goes wrong is in what this gives back. */
  async turn(on: boolean): Promise<PhoneView> {
    this.failure = undefined;
    this.checkAt = this.takeAt = 0;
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
    const isBusy = readJson<Said>(this.saidFile)?.isBusy === true;
    for (const port of [...(before ? [before] : []), ...this.ports.filter((p) => p !== before)]) {
      if ((await this.tailscale.at(name, port)) === 'other' || !(await this.tryOut(name, port, port === before && !isBusy ? LETS_GO_MS : 0))) continue;
      const left = [...(this.plan?.left ?? []), ...(before ? [before] : [])].filter((p) => p !== port);
      fs.rmSync(this.saidFile, { force: true });
      return this.write({ on: true, port, ...(left.length && { left }) });
    }
    throw new Error(`The ports ${this.ports[0]} to ${this.ports.at(-1)} are all in use on this Mac`);
  }

  /** Whether the port is free. Fails if Tailscale doesn't lead to it. Nobody else can have the port meanwhile. */
  private async tryOut(name: string, port: number, wait: number): Promise<boolean> {
    const isHere = this.port === port;
    const server = isHere ? undefined : await holdPort(port, wait);
    if (!isHere && !server) return false;
    const { plan } = this;
    this.write({ on: false, port: plan?.port ?? port, ...(plan?.left && { left: plan.left }), tried: { port, until: Date.now() + TRIES_MS } });
    try {
      await this.tailscale.open(port);
      if ((await this.tailscale.at(name, port)) !== 'ours') throw new Error('Tailscale did not take the address. Look at “tailscale serve status” in a terminal');
      return true;
    } finally {
      if (server) {
        const isGone = await this.tailscale.takeOut(port).then(
          () => true,
          () => false,
        );
        const { tried: _, ...rest } = this.plan!;
        this.write(isGone ? rest : { ...rest, left: [...new Set([...(rest.left ?? []), port])] });
        server.close();
      }
    }
  }

  private async turnOff(): Promise<void> {
    const { plan } = this;
    this.devices.dropCode();
    this.alerts.forget();
    if (!plan?.on) return;
    // From here on, the window with the door answers nobody.
    this.write({ on: false, port: plan.port, left: [...(plan.left ?? []), plan.port] });
    this.quiet();
    await this.takeAway();
  }

  /** What is left in Tailscale. Tries it again later if Tailscale is off now. */
  private async takeAway(): Promise<void> {
    if (this.plan?.tried && Date.now() > this.plan.tried.until) {
      const { tried, ...now } = this.plan;
      this.write({ ...now, left: [...new Set([...(now.left ?? []), tried!.port])] });
    }
    for (const port of this.plan?.left ?? []) {
      try {
        await this.tailscale.takeOut(port);
      } catch (err) {
        this.takeAt = Date.now() + CHECK.often;
        this.o.problem(errMessage(err));
        return;
      }
      // The user can have turned it on or off meanwhile.
      const { plan } = this;
      if (!plan?.left) return;
      const { left: before, ...rest } = plan;
      const left = before!.filter((p) => p !== port);
      this.write({ ...rest, ...(left.length && { left }) });
      this.o.changed();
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

  private alertsOf(id: string): { key: string; to?: string } {
    const to = this.devices.alertsTo(id)?.endpoint;
    return { key: this.alerts.push.publicKey, ...(to && { to }) };
  }

  /** The user turned them on or off on the phone. */
  private setAlerts(id: string, to: PushAddress | null, isNew: boolean): void {
    const address = to ? addressFrom(to) : undefined;
    if (to && !address) throw new Error('Antiphon can’t send alerts to this browser');
    this.devices.alert(id, address);
    if (address && isNew) this.alerts.greet(id);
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

  /** Whether this window is the one to have the door at this port. The user, or another window, can have changed that meanwhile. */
  private isMine(port: number): boolean {
    return !this.isOver && this.wanted === port && this.lease.isOwner;
  }

  private tick(): Promise<void> {
    if (this.isOver) return Promise.resolve();
    return (this.ticking ??= this.look()
      .catch((err: unknown) => this.o.problem(errMessage(err)))
      .finally(() => (this.ticking = undefined)));
  }

  private async look(): Promise<void> {
    const port = this.wanted;
    if (port !== undefined && !this.isLeasing) {
      this.isLeasing = true;
      this.lease.start();
    } else if (port === undefined && this.isLeasing) {
      this.isLeasing = false;
      this.lease.release();
    }
    if (this.port !== undefined && !this.isMine(this.port)) await this.letGo(this.port);
    if (port !== undefined && this.isMine(port)) await this.hold(port);
    // They don't need Tailscale.
    if (port !== undefined && this.isMine(port)) this.lookForAlerts();
    if (Date.now() > this.takeAt) await this.takeAway();
  }

  /** Whatever goes wrong there, the door goes on. */
  private lookForAlerts(): void {
    try {
      this.alerts.look(this.o.windows());
    } catch (err) {
      this.o.problem(`Alerts: ${errMessage(err)}`);
    }
  }

  /** The port first, then the entry that leads to it. */
  private async hold(port: number): Promise<void> {
    if (!this.door && !(await this.listen(port))) return;
    // It still has another port, which it could not let go of.
    if (this.port !== port || Date.now() < this.checkAt) return;
    try {
      const isNew = !this.net;
      await this.check(port);
      // A window that closes at the same moment can take the entry away just after this.
      this.checkAt = Date.now() + (isNew ? CHECK.soon : CHECK.often);
    } catch (err) {
      this.checkAt = Date.now() + CHECK.again;
      this.say(problemOf(err));
    }
  }

  /** Takes the port. The door answers nobody until it was checked who can get to it. */
  private async listen(port: number): Promise<boolean> {
    const door = new PhoneDoor({
      devices: this.devices,
      desk: {
        mac: this.o.mac,
        windows: () => this.o.windows(),
        projects: () => this.projects(),
        openProject: (name) => this.openProject(name),
        alerts: (id) => this.alertsOf(id),
        setAlerts: (id, to, isNew) => this.setAlerts(id, to, isNew),
      },
      files: this.o.files(),
      chat: { html: chatHtml, files: this.o.chatFiles() },
      where: () => (this.net && this.wanted === port ? { host: `${this.net.name}:${port}`, login: this.net.login } : undefined),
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
      await this.busy(port, err);
      return false;
    }
    this.busySince = undefined;
    this.checkAt = 0;
    [this.door, this.port, this.net] = [door, port, undefined];
    return true;
  }

  /** The window that had it is just closing or stands still, or another program has the port. That one could pretend to be Antiphon. */
  private async busy(port: number, err: unknown): Promise<void> {
    if (!this.busySince || Date.now() > this.checkAt) {
      this.busySince ??= Date.now();
      this.checkAt = Date.now() + CHECK.again;
      this.o.problem(`Port ${port}: ${errMessage(err)}`);
      await this.tailscale.takeOut(port).catch((e: unknown) => this.o.problem(errMessage(e)));
    }
    if (Date.now() - this.busySince < LETS_GO_MS) return;
    this.say({
      isBusy: true,
      problem: `Something else on this Mac uses port ${port}: another program, or a window of Antiphon that doesn’t respond. Until it is free again, phones can’t get here. To see what it is, use “lsof -i :${port}” in a terminal. If you turn this off and on, Antiphon takes another port, and then you have to put it on the Home Screen of your phone again.`,
    });
  }

  /** Whether phones can get here, and only phones. */
  private async check(port: number): Promise<void> {
    const net = await this.tailscale.status();
    const there = await this.tailscale.at(net.name, port);
    if (there === 'other') throw new Error(`Tailscale leads port ${port} to something else now. Turn this off and on again`);
    if (await this.tailscale.isPublic(net.name, port)) {
      this.quiet();
      throw new Error(`Port ${port} is open to the whole internet with Tailscale Funnel, so Antiphon doesn’t answer there. Turn Funnel off for it`);
    }
    if (!this.isMine(port)) return;
    if (!there) await this.tailscale.open(port);
    if (this.isMine(port)) {
      this.net = net;
      return this.say({ url: `https://${net.name}:${port}/` });
    }
    // Turned off meanwhile, and what was to be taken away can be back.
    const { plan } = this;
    if (plan && this.wanted !== port) this.write({ ...plan, left: [...new Set([...(plan.left ?? []), port])] });
  }

  /** From now on the door answers nobody. It still has the port, so that nobody else can answer there. */
  private quiet(): void {
    this.net = undefined;
    this.door?.look();
  }

  /** The entry first, then the port. */
  private async letGo(port: number): Promise<void> {
    this.quiet();
    if (Date.now() < this.letAt) return;
    try {
      await this.tailscale.takeOut(port);
    } catch (err) {
      this.o.problem(errMessage(err));
      // While Tailscale still leads here, this window stays there. If another window is to have the door at this port, that one does.
      if (this.wanted !== port) {
        this.letAt = Date.now() + LETS_AGAIN_MS;
        return;
      }
    }
    await this.shut();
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

/** The page of a chat as the phone shows it, in the style that the desktop app begins with. */
const chatHtml = (): string =>
  pageHtml({
    css: '/panel.css',
    script: '/panel.js',
    cspSource: "'self'",
    nonce: randomBytes(16).toString('hex'),
    inTab: true,
    theme: '/theme.css',
    app: { name: 'Antiphon', has: { voice: false, screen: false, editor: false, pages: false, claudePanel: false, trustPage: false, mac: false, phone: false, awake: false, trash: true } },
  }).replace('<html ', '<html data-style="choirs" data-colors="paper" ');

const STILL_THERE = 'Tailscale could not be told, so its entry for Antiphon is still there. Nothing answers there now. Antiphon tries again until it is gone.';

const problemOf = (err: unknown) => ({ problem: errMessage(err), ...(err instanceof TailscaleError && err.solve && { solve: err.solve }) });

/** Takes the port and says nothing there. Waits so long for one that is just let go. */
async function holdPort(port: number, wait: number): Promise<net.Server | undefined> {
  for (const end = Date.now() + wait; ;) {
    const held = await new Promise<net.Server | undefined>((resolve) => {
      const server = net.createServer((socket) => socket.destroy());
      server.once('error', () => resolve(undefined));
      server.listen(port, '127.0.0.1', () => resolve(server));
    });
    if (held || Date.now() > end) return held;
    await sleep(200);
  }
}

/** Two windows of a project both list the runs that can be resumed. The one that works on it counts, or else the one that was used last. */
function runsOf(windows: LiveWindow[], latest: LiveWindow): PhoneRun[] {
  const all = new Map<string, PhoneRun>();
  for (const w of [latest, ...windows.filter((x) => x !== latest)])
    for (const r of w.runs) {
      if (all.has(r.id) && !r.steps) continue;
      const [chat] = windows.flatMap((x) => x.chats.filter((c) => c.run === r.id).map((c) => ({ window: x.id, chat: c })));
      const waits = r.state === 'waiting' || r.ask !== undefined || chat?.chat.waiting;
      all.set(r.id, {
        window: w.id,
        id: r.id,
        workflow: r.workflow,
        title: r.title,
        state: r.state,
        ...(r.steps && { steps: r.steps, at: r.at }),
        ...(waits && { waits: true as const }),
        ...(chat && { chat: { window: chat.window, chat: chat.chat.id } }),
      });
    }
  return [...all.values()];
}
