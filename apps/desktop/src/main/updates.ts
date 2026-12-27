import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { errMessage } from '@antiphon/core/util';
import type { Tone } from '@antiphon/shared/desk/messages';
import { isObject } from './files';

const REPOSITORY = 'Hannibal0416/antiphon';
/** Without a token, GitHub answers 60 of these an hour. The extension has releases there too, so this asks for more than one. */
const RELEASES = `https://api.github.com/repos/${REPOSITORY}/releases?per_page=50`;
const EVERY_MS = 6 * 60 * 60_000;
/** The start of the app has enough to do. */
const FIRST_MS = 30_000;

export interface Release {
  version: string;
  url: string;
}

const partsOf = (version: string) => version.split('.').map(Number);
export const isNewer = (a: string, b: string) => {
  const [x, y] = [partsOf(a), partsOf(b)];
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i] > y[i];
};

/** The highest version of the app that is out, if it is newer than this one. Those of the extension are called v1.2.3. */
export function newest(releases: unknown, now: string): Release | undefined {
  let best: Release | undefined;
  for (const r of Array.isArray(releases) ? releases : []) {
    if (!isObject(r) || r.draft || r.prerelease) continue;
    const version = /^desktop-v(\d+\.\d+\.\d+)$/.exec(String(r.tag_name))?.[1];
    if (!version || !isNewer(version, best?.version ?? now)) continue;
    // Its address is known, so nothing in the answer can lead anywhere else.
    const file = `Antiphon-${version}-mac-arm64.zip`;
    if (!Array.isArray(r.assets) || !r.assets.some((a) => isObject(a) && a.name === file)) continue;
    best = { version, url: `https://github.com/${REPOSITORY}/releases/download/desktop-v${version}/${file}` };
  }
  return best;
}

/** What Electron has for this, which uses the updater of the Mac. It takes only what the same developer has signed. */
export interface Updater {
  setFeedURL(o: { url: string }): void;
  checkForUpdates(): void;
  on(event: 'error', heard: (err: Error) => void): unknown;
  on(event: 'update-downloaded', heard: () => void): unknown;
}

export interface UpdatesHost {
  updater: Updater;
  version: string;
  /** Why this app can't update itself. */
  cannot(): string | undefined;
  /** The user lets it look by itself. */
  isOn(): boolean;
  say(tone: Tone, text: string): void;
  /** It is there, and is used at the next start. */
  ready(version: string): void;
  log(text: string): void;
  /** Electron's, which knows the proxy of the Mac. */
  fetch(url: string, o: { headers: Record<string, string>; signal: AbortSignal }): Promise<Response>;
}

/** Looks for a newer Antiphon at GitHub now and then, loads it, and leaves it to the user when to start it. */
export class Updates {
  /** What the Mac loads now, or has loaded. */
  private version: string | undefined;
  private isReady = false;
  /** The user waits to hear what comes of it. */
  private isAsked = false;
  private looking: Promise<void> | undefined;
  private feed: http.Server | undefined;

  constructor(private readonly host: UpdatesHost) {
    host.updater.on('error', (err) => this.failed(err.message));
    host.updater.on('update-downloaded', () => {
      this.feed?.close();
      if (!this.version) return;
      this.isReady = true;
      this.isAsked = false;
      host.ready(this.version);
    });
  }

  /** By itself, for as long as the app is open. */
  begin(first = FIRST_MS, every = EVERY_MS): void {
    const look = () => void (this.host.isOn() && this.look(false));
    setTimeout(look, first).unref();
    setInterval(look, every).unref();
  }

  /** `isAsked`: from the menu, so the user hears what comes of it, also if nothing does. */
  async look(isAsked: boolean): Promise<void> {
    const { host } = this;
    const why = host.cannot();
    if (why) return isAsked ? host.say('info', why) : undefined;
    if (this.isReady) return isAsked ? host.say('info', `Antiphon ${this.version} is ready. It is used once you restart Antiphon.`) : undefined;
    this.isAsked ||= isAsked;
    if (this.version) return this.say(`Antiphon ${this.version} is on its way.`);
    // One that began by itself is as good as a new one.
    return (this.looking ??= this.find().finally(() => (this.looking = undefined)));
  }

  private async find(): Promise<void> {
    const { host } = this;
    try {
      const next = newest(await this.releases(), host.version);
      if (!next) {
        this.say(`Antiphon ${host.version} is the newest one.`);
        this.isAsked = false;
        return;
      }
      this.version = next.version;
      this.say(`Antiphon ${next.version} is on its way.`);
      host.updater.setFeedURL({ url: await this.answers(next) });
      host.updater.checkForUpdates();
    } catch (err) {
      this.failed(errMessage(err));
    }
  }

  private async releases(): Promise<unknown> {
    const ask = this.host.fetch(RELEASES, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000) });
    const res = await ask.catch((err) => {
      throw new Error(`GitHub can’t be reached (${errMessage(err)})`);
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return res.json();
  }

  private say(text: string): void {
    if (this.isAsked) this.host.say('info', text);
    else this.host.log(`Update: ${text}\n`);
  }

  private failed(why: string): void {
    this.host.log(`Update: ${why}\n`);
    this.feed?.close();
    this.version = undefined;
    this.isReady = false;
    if (this.isAsked) this.host.say('error', `Antiphon could not be updated: ${why}`);
    this.isAsked = false;
  }

  /** The updater of the Mac wants to ask a server which file to load. This is one, for nobody but this Mac, and only for that. */
  private async answers({ version, url }: Release): Promise<string> {
    this.feed?.close();
    const feed = (this.feed = http.createServer((_, res) => res.setHeader('content-type', 'application/json').end(JSON.stringify({ url, name: version }))));
    await new Promise<void>((resolve, reject) => feed.once('error', reject).listen(0, '127.0.0.1', resolve));
    feed.unref();
    return `http://127.0.0.1:${(feed.address() as AddressInfo).port}/`;
  }
}
