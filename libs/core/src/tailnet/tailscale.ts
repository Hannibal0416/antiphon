import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { isIP } from 'node:net';

/** What the user has to do so that it works, in words for them. */
export class TailscaleError extends Error {
  constructor(
    message: string,
    /** The page of Tailscale for it. */
    readonly solve?: string,
  ) {
    super(message);
  }
}

/** This Mac in the user's Tailscale network. */
export interface Tailnet {
  /** Such as "my-mac.tail1234.ts.net". */
  name: string;
  /** Who is signed in on this Mac. */
  login: string;
}

/** Another Mac of the same user in this network. */
export interface Peer {
  /** Such as "my-mac.tail1234.ts.net". */
  name: string;
  /** As its user calls it, such as "Hannibal's MacBook Pro". */
  mac: string;
  online: boolean;
  /** Where it is, if its name can't be looked up. */
  address?: string;
}

/** An app that was opened from the Dock doesn't know the folders of the user's shell. */
const PLACES = ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'];
const TAKES_MS = 15_000;
/** Where Tailscale sends the user to switch something on. */
const ITS_PAGE = /https:\/\/login\.tailscale\.com\/[\w/?=&%.-]+/;
export const INSTALL = 'https://tailscale.com/download/mac';

/** Its app is the program too. This says that it is asked as one. */
const ENV = () => ({ ...process.env, TAILSCALE_BE_CLI: '1' });

const localUrl = (port: number) => `http://127.0.0.1:${port}`;
const isOurs = (handlers: Record<string, { Proxy?: string }> | undefined, port: number) => Object.keys(handlers ?? {}).length === 1 && handlers!['/']?.Proxy === localUrl(port);

interface Status {
  BackendState?: string;
  Self?: { DNSName?: string; UserID?: number; Tags?: string[] };
  User?: Record<string, { LoginName?: string }>;
  Peer?: Record<string, { DNSName?: string; HostName?: string; OS?: string; UserID?: number; Online?: boolean; TailscaleIPs?: string[]; Tags?: string[] }>;
}
interface Serve {
  TCP?: Record<string, unknown>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
}

/**
 * Tailscale brings the user's phone and other laptops to this Mac, and nobody else: it encrypts all of it, and gives the Mac a
 * name and a certificate, without which a page can't be on the Home Screen with alerts. Only the entry with our port is ever changed.
 */
export class Tailscale {
  /** The program, once it was found. */
  private file: string | undefined;

  async status(): Promise<Tailnet> {
    const status = parse<Status>(await this.run(['status', '--json']));
    if (status?.BackendState !== 'Running') throw new TailscaleError('Tailscale is off or not signed in. Open it on this Mac and connect.');
    const name = status.Self?.DNSName?.replace(/\.$/, '').toLowerCase();
    if (!name || !/^[a-z0-9.-]+$/.test(name))
      throw new TailscaleError('Tailscale gives this Mac no name. Switch on MagicDNS on the DNS page of its settings.', 'https://login.tailscale.com/admin/dns');
    // Without this, everybody in the network would get to the page. A Mac with tags belongs to nobody.
    const login = status.Self?.Tags?.length ? undefined : status.User?.[String(status.Self?.UserID)]?.LoginName;
    if (!login) throw new TailscaleError('Tailscale doesn’t say who this Mac belongs to, as with a Mac that has tags. Sign in to Tailscale on it with your own account.');
    return { name, login };
  }

  /** The user's other Macs. Not those of others in the same network, nor those with tags, which belong to nobody. */
  async peers(): Promise<Peer[]> {
    const status = parse<Status>(await this.run(['status', '--json']));
    return Object.values(status?.Peer ?? {}).flatMap(({ DNSName = '', HostName, OS, UserID, Online, TailscaleIPs, Tags }) => {
      const name = DNSName.replace(/\.$/, '').toLowerCase();
      if (OS !== 'macOS' || UserID !== status?.Self?.UserID || Tags?.length || !/^[a-z0-9.-]+$/.test(name)) return [];
      const address = TailscaleIPs?.find((ip) => isIP(ip) === 4) ?? TailscaleIPs?.[0];
      return [{ name, mac: HostName || name.split('.')[0], online: Online === true, ...(address && { address }) }];
    });
  }

  /** What the user has at this port already: ours, something else, or nothing. */
  async at(name: string, port: number): Promise<'ours' | 'other' | undefined> {
    const serve = parse<Serve>(await this.run(['serve', 'status', '--json']));
    const web = serve?.Web?.[`${name}:${port}`]?.Handlers;
    if (web) return isOurs(web, port) ? 'ours' : 'other';
    return serve?.TCP?.[port] ? 'other' : undefined;
  }

  /** Whether the user, or something else, opened this port to the whole internet. */
  async isPublic(name: string, port: number): Promise<boolean> {
    return parse<Serve>(await this.run(['serve', 'status', '--json']))?.AllowFunnel?.[`${name}:${port}`] === true;
  }

  /** From now on, also after a restart of the Mac, https://name:port is what listens at this port on the Mac itself. */
  async open(port: number): Promise<void> {
    await this.run(['serve', '--bg', `--https=${port}`, localUrl(port)]);
  }

  /** Takes our entry for this port away, if there is one. */
  async takeOut(port: number): Promise<void> {
    const web = parse<Serve>(await this.run(['serve', 'status', '--json']))?.Web ?? {};
    if (Object.entries(web).some(([at, w]) => at.endsWith(`:${port}`) && isOurs(w.Handlers, port))) await this.run(['serve', `--https=${port}`, 'off']);
  }

  /** The same without waiting, for a window that is gone in a moment. */
  closeSoon(port: number): void {
    const file = this.file ?? PLACES.find((f) => f.startsWith('/') && fs.existsSync(f)) ?? PLACES[0];
    const child = spawn(file, ['serve', `--https=${port}`, 'off'], { detached: true, stdio: 'ignore', env: ENV() });
    child.on('error', () => {});
    child.unref();
  }

  private async run(args: string[]): Promise<string> {
    for (const file of this.file ? [this.file] : PLACES) {
      if (file.startsWith('/') && !fs.existsSync(file)) continue;
      const output = await run(file, args);
      if (output === undefined) continue;
      this.file = file;
      return output;
    }
    this.file = undefined;
    throw new TailscaleError('Tailscale is not on this Mac. Install it, sign in, and do the same on your other device.', INSTALL);
  }
}

/** Undefined if the program isn't there. */
function run(file: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    let said = '';
    const child = execFile(file, args, { timeout: TAKES_MS, env: ENV() }, (err, stdout, stderr) => {
      if (err?.code === 'ENOENT') return resolve(undefined);
      if (!err) return resolve(stdout);
      reject(problemIn(`${stdout}\n${stderr}`) ?? new TailscaleError(`Tailscale could not do that: ${(stderr || stdout || err.message).trim().split('\n')[0]}`));
    });
    // It waits at the page where the user has to switch it on, and says so meanwhile.
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('data', (text: string) => {
        said += text;
        const problem = problemIn(said);
        // Its address can come in two parts.
        if (problem && /\s$/.test(said)) {
          child.kill();
          reject(problem);
        }
      });
    }
  });
}

function problemIn(said: string): TailscaleError | undefined {
  const page = ITS_PAGE.exec(said)?.[0];
  return page ? new TailscaleError('Tailscale has to be told once that this Mac may show pages to your other devices. Switch it on on its page, then try again here.', page) : undefined;
}

function parse<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}
