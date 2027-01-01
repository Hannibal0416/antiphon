import { randomBytes } from 'node:crypto';
import type { PhoneCode, PhoneDevice, PhoneView } from '@antiphon/shared/phone/api';
import type { PhoneProject, PhoneRun, PushAddress } from '@antiphon/shared/phone/messages';
import { host } from '../host';
import { sharedDir } from '../live/files';
import { appOf, projectName, type LiveWindow } from '../live/registry';
import { pageHtml } from '../panel/html';
import { isSameFolder } from '../projects';
import { Entry } from '../tailnet/entry';
import { errMessage, sleep, tilde } from '../util';
import { Alerts } from './alerts';
import { Devices } from './devices';
import { PhoneDoor } from './door';
import { addressFrom } from './push';

/** The first of these that is free. It stays the same, because the page on the phone's Home Screen has it in its address. */
const FIRST_PORT = 47610;
/** How often it looks whether a new window is there. */
const LOOKS_MS = 500;
/** A new window has this long to say that Antiphon runs in it. */
const OPENS_MS = 60_000;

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
 * The user's phone and this Mac. Off until the user turns it on. Then one window has the door for all of them, and passes what a
 * phone does on to the window that has the chat. `tailnet/entry.ts` says how Tailscale leads there.
 */
export class Phone {
  readonly devices: Devices;
  private readonly alerts: Alerts;
  private readonly entry: Entry<PhoneDoor>;
  private isOver = false;

  constructor(private readonly o: PhoneOptions) {
    const dir = sharedDir('phone');
    this.devices = new Devices(dir);
    this.alerts = new Alerts({ dir, devices: this.devices, sawAt: (device, about) => this.entry.door?.sawAt(device, about) ?? 0, problem: (text) => o.problem(text) });
    this.entry = new Entry({
      window: o.window,
      dir,
      // The tests run many at the same time.
      ports: Array.from({ length: 10 }, (_, i) => (Number(process.env.ANTIPHON_PHONE_PORT) || FIRST_PORT) + i),
      make: (_, where) =>
        new PhoneDoor({
          devices: this.devices,
          desk: {
            mac: o.mac,
            windows: () => o.windows(),
            projects: () => this.projects(),
            openProject: (name) => this.openProject(name),
            alerts: (id) => this.alertsOf(id),
            setAlerts: (id, to, isNew) => this.setAlerts(id, to, isNew),
          },
          files: o.files(),
          chat: { html: chatHtml, files: o.chatFiles() },
          where,
          added: (device) => {
            o.added(device);
            o.changed();
          },
          problem: (text) => o.problem(text),
        }),
      windows: () => o.windows().map((w) => w.id),
      busy: (port) =>
        `Something else on this Mac uses port ${port}: another program, or a window of Antiphon that doesn’t respond. Until it is free again, phones can’t get here. To see what it is, use “lsof -i :${port}” in a terminal. If you turn this off and on, Antiphon takes another port, and then you have to put it on the Home Screen of your phone again.`,
      changed: () => o.changed(),
      problem: (text) => o.problem(text),
      // They don't need Tailscale.
      held: () => this.lookForAlerts(),
      turnedOff: () => {
        this.devices.dropCode();
        this.alerts.forget();
      },
      leaving: () => this.alerts.quiet(),
    });
  }

  start(): void {
    this.entry.start();
  }

  /** Before the window closes. */
  leave(): Promise<void> {
    this.isOver = true;
    return this.entry.leave();
  }

  dispose(): void {
    this.isOver = true;
    this.entry.dispose();
  }

  // --------------------------------------------------------- for the user

  view(): PhoneView {
    return { ...this.entry.view(), hasCode: this.devices.hasCode, devices: this.devices.list() };
  }

  /** Whatever goes wrong is in what this gives back. */
  async turn(on: boolean): Promise<PhoneView> {
    await this.entry.turn(on);
    return this.view();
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
    this.entry.door?.look();
    this.o.changed();
  }

  /** Whatever goes wrong there, the door goes on. */
  private lookForAlerts(): void {
    try {
      this.alerts.look(this.o.windows());
    } catch (err) {
      this.o.problem(`Alerts: ${errMessage(err)}`);
    }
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
    for (; !(window = this.windowWith(folder)) && Date.now() < end && !this.isOver;) await sleep(LOOKS_MS);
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
    app: {
      name: 'Antiphon',
      has: {
        voice: false,
        screen: false,
        editor: false,
        openFiles: false,
        pages: false,
        claudePanel: false,
        trustPage: false,
        mac: false,
        phone: false,
        awake: false,
        finder: false,
        trash: true,
        browserWindow: false,
      },
    },
  }).replace('<html ', '<html data-style="choirs" data-colors="paper" ');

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
