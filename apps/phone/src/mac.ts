import { PHONE_VERSION, type ChatRef, type FromPhone, type ToPhone } from '@antiphon/shared/phone/messages';

/** The Mac says every 15 seconds that it is there. */
const SILENT_MS = 40_000;
/** So long a message is tried again, when the phone is in a tunnel or the Mac just hands over to another window. */
const TRIES_MS = 60_000;
const PAUSE_MS = 1000;
/** iOS stops everything of a page in the background, and doesn't say that its connection is gone. */
const AWAY_MS = 3000;

/** The Mac doesn't know this phone, or not any more. */
export class NotAdded extends Error {}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const newId = () => crypto.randomUUID();

async function post(path: string, body: unknown): Promise<{ status: number; value?: unknown; error?: string }> {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const answer = (await res.json().catch(() => ({}))) as { value?: unknown; error?: string };
  return { status: res.status, ...answer };
}

/** Which Mac this phone belongs to. Undefined if none knows it. */
export async function whoAmI(): Promise<{ mac: string; device: string } | undefined> {
  const res = await fetch('/api/me');
  if (res.status === 401) return undefined;
  const answer = (await res.json()) as { mac: string; device: string; error?: string };
  if (!res.ok) throw new Error(answer.error ?? 'Your Mac doesn’t answer');
  return answer;
}

export async function addMe(code: string, name: string): Promise<void> {
  const res = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name }) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Your Mac doesn’t answer');
}

export interface MacEvents {
  heard(message: ToPhone): void;
  /** Whether the Mac is there now. */
  connected(is: boolean): void;
}

/** The connection to the Mac. It mends itself, and nothing is lost or comes twice. */
export class Mac {
  /** Another one each time the page is opened. */
  private readonly page = newId();
  private source: EventSource | undefined;
  private last = 0;
  private heardAt = 0;
  private hiddenAt = 0;
  private isOver = false;
  private isConnected = false;
  /** The chats that are open, which a new line has to open again. */
  private readonly open = new Map<string, ChatRef>();
  private waiting: (() => void)[] = [];

  constructor(private readonly on: MacEvents) {}

  start(): void {
    this.connect();
    setInterval(() => {
      if (!this.isOver && !document.hidden && Date.now() - this.heardAt > SILENT_MS) this.connect();
    }, 5000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.hiddenAt = Date.now();
      else if (!this.isOver && Date.now() - this.hiddenAt > AWAY_MS) this.connect();
    });
    window.addEventListener('online', () => !this.isOver && this.connect());
  }

  private connect(): void {
    this.source?.close();
    this.heardAt = Date.now();
    const source = (this.source = new EventSource(`/api/stream?page=${this.page}&after=${this.last}`));
    source.addEventListener('alive', () => (this.heardAt = Date.now()));
    source.addEventListener('message', (e) => {
      if (this.source !== source) return;
      this.heardAt = Date.now();
      this.last = Number(e.lastEventId);
      this.heard(JSON.parse(e.data as string) as ToPhone);
    });
    source.addEventListener('open', () => this.source === source && this.say(true));
    source.addEventListener('error', () => {
      if (this.source !== source) return;
      this.say(false);
      // Otherwise it tries again by itself.
      if (source.readyState === EventSource.CLOSED) void this.look();
    });
  }

  /** The Mac refused: this phone was removed, or another window is just taking over. */
  private async look(): Promise<void> {
    try {
      if (!(await whoAmI())) return this.end();
    } catch {
      // Not there now.
    }
    await sleep(PAUSE_MS);
    if (!this.isOver) this.connect();
  }

  private heard(message: ToPhone): void {
    if (message.type === 'hello') {
      if (message.version !== PHONE_VERSION) return location.reload();
      for (const chat of this.open.values()) void this.do({ type: 'open', chat }).catch(() => {});
      for (const go of this.waiting.splice(0)) go();
    }
    if (message.type === 'closed') this.open.delete(keyOf(message.chat));
    this.on.heard(message);
    if (message.type === 'removed') this.end();
  }

  private end(): void {
    if (this.isOver) return;
    this.isOver = true;
    this.source?.close();
    this.say(false);
    this.on.heard({ type: 'removed' });
  }

  private say(is: boolean): void {
    if (is === this.isConnected) return;
    this.isConnected = is;
    this.on.connected(is);
  }

  /** Ends once it has arrived. Sent again with the same key, so it is done once, however often the connection breaks. */
  async do(what: FromPhone): Promise<unknown> {
    if (what.type === 'open') this.open.set(keyOf(what.chat), what.chat);
    if (what.type === 'leave') this.open.delete(keyOf(what.chat));
    const key = newId();
    for (const end = Date.now() + TRIES_MS; ;) {
      const answer = await post('/api/do', { page: this.page, key, what }).catch(() => undefined);
      if (answer?.status === 200) return answer.value;
      if (answer?.status === 401) throw new NotAdded('Your Mac doesn’t know this phone any more');
      // The line is a new one, which comes with "hello".
      const isLost = answer?.status === 409;
      if (answer && !isLost && answer.status < 500) throw new Error(answer.error ?? 'That didn’t work');
      if (Date.now() > end || this.isOver) throw new Error('Your Mac doesn’t answer. Is it awake, with VS Code or Antiphon open?');
      if (isLost) await Promise.race([new Promise<void>((r) => this.waiting.push(r)), sleep(2 * PAUSE_MS)]);
      else await sleep(PAUSE_MS);
    }
  }
}

export const keyOf = ({ window, chat }: ChatRef): string => `${window} ${chat}`;
