import { PHONE_VERSION, type ChatRef, type FromPhone, type ToPhone } from '@antiphon/shared/phone/messages';
import { hashOf, makeKeys, publicHalf, signed, type Me } from './key';

/** The Mac says every 15 seconds that it is there. */
const SILENT_MS = 40_000;
/** So long a message is tried again, when the phone is in a tunnel or the Mac just hands over to another window. */
const TRIES_MS = 60_000;
/** A project has to open first, in a window that starts Antiphon. */
const PROJECT_MS = 3 * 60_000;
const PAUSE_MS = 1000;
/** iOS stops everything of a page in the background, and doesn't say that its connection is gone. */
const AWAY_MS = 3000;
/** Whoever answers at all does so soon, apart from opening something. */
const ANSWERS_MS = 100_000;

const NOBODY = 'Your Mac doesn’t answer. Is it awake, with VS Code or Antiphon open, and is Tailscale on here?';

/** The Mac doesn't know this phone, or not any more. */
export class NotAdded extends Error {}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const newId = () => crypto.randomUUID();

interface Answer {
  status: number;
  value?: unknown;
  error?: string;
  why?: string;
  [more: string]: unknown;
}

/** What the browser says about a lost connection helps nobody. */
async function ask(path: string, options: RequestInit = {}): Promise<Response> {
  return fetch(path, { ...options, signal: options.signal ?? AbortSignal.timeout(ANSWERS_MS) }).catch(() => {
    throw new Error(NOBODY);
  });
}

async function answerOf(res: Response): Promise<Answer> {
  // Tailscale answers in its own way when nobody is there.
  return { ...((await res.json().catch(() => ({}))) as object), status: res.status };
}

const json = (body: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Adds this phone with the code of the Mac. */
export async function addMe(code: string, name: string): Promise<Me> {
  const keys = await makeKeys();
  const { status, id, error } = await answerOf(await ask('/api/pair', json({ code, name, key: await publicHalf(keys) })));
  if (status !== 200) throw new Error(error ?? NOBODY);
  return { id: id as string, keys };
}

/** Signs what it asks for, so that the Mac knows that it is this phone, and nobody else can use it. */
export class SignedIn {
  private session: Promise<{ session: string; challenge: string }> | undefined;
  private n = 0;

  constructor(private readonly me: Me) {}

  private async begin(): Promise<{ session: string; challenge: string }> {
    const { status, session, challenge, error, why } = await answerOf(await ask('/api/session', json({ id: this.me.id })));
    if (why === 'removed') throw new NotAdded(error);
    if (status !== 200) throw new Error(error ?? NOBODY);
    this.n = 0;
    return { session: session as string, challenge: challenge as string };
  }

  /** The door can be a new one, which doesn't know what was signed for the one before. */
  async ask(path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    for (let isAgain = false; ; isAgain = true) {
      const began = (this.session ??= this.begin());
      let it: { session: string; challenge: string };
      try {
        it = await began;
      } catch (err) {
        if (this.session === began) this.session = undefined;
        throw err;
      }
      const n = ++this.n;
      const options = body === undefined ? { method: 'GET' } : json(body);
      const text = [it.challenge, n, options.method, path, await hashOf('body' in options ? options.body : '')].join('\n');
      const headers = { ...('headers' in options && options.headers), Antiphon: `${it.session}.${n}.${await signed(this.me, text)}` };
      const res = await ask(path, { ...options, headers, ...(signal && { signal }) });
      if (res.status !== 401) return res;
      const { why, error } = await answerOf(res);
      if (why === 'removed') throw new NotAdded(error);
      if (isAgain) throw new Error(error ?? NOBODY);
      if (this.session === began) this.session = undefined;
    }
  }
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
  private readonly door: SignedIn;
  private reading: AbortController | undefined;
  private line = '';
  private last = 0;
  private heardAt = 0;
  private hiddenAt = 0;
  private isOver = false;
  private isConnected = false;
  private readonly watching: number;
  /** The chats that are open, which a new line has to open again. */
  private readonly open = new Map<string, ChatRef>();
  private waiting: (() => void)[] = [];

  constructor(
    me: Me,
    private readonly on: MacEvents,
  ) {
    this.door = new SignedIn(me);
    this.watching = window.setInterval(() => {
      if (!document.hidden && Date.now() - this.heardAt > SILENT_MS) this.connect();
    }, 5000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.hiddenAt = Date.now();
      else if (Date.now() - this.hiddenAt > AWAY_MS) this.connect();
    });
    window.addEventListener('online', () => this.connect());
    this.connect();
  }

  private connect(): void {
    if (this.isOver) return;
    this.reading?.abort();
    this.heardAt = Date.now();
    const reading = (this.reading = new AbortController());
    void this.read(reading.signal).catch(async (err: unknown) => {
      if (this.reading !== reading) return;
      if (err instanceof NotAdded) return this.end();
      this.say(false);
      await sleep(PAUSE_MS);
      if (this.reading === reading) this.connect();
    });
  }

  /** Goes on after the last thing that it got. Only ends by failing. */
  private async read(signal: AbortSignal): Promise<never> {
    const res = await this.door.ask(`/api/stream?page=${this.page}&line=${this.line}&after=${this.last}`, undefined, signal);
    if (!res.ok || !res.body) throw new Error((await answerOf(res)).error ?? NOBODY);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (let rest = ''; ;) {
      const { value, done } = await reader.read();
      if (done || signal.aborted) throw new Error(NOBODY);
      this.heardAt = Date.now();
      const events = (rest + decoder.decode(value, { stream: true })).split('\n\n');
      rest = events.pop()!;
      for (const event of events) {
        const [, n, data] = /^id: (\d+)\ndata: (.*)$/.exec(event) ?? [];
        if (!n || signal.aborted) continue;
        this.last = Number(n);
        this.heard(JSON.parse(data) as ToPhone);
      }
      this.say(true);
    }
  }

  private heard(message: ToPhone): void {
    if (message.type === 'hello') {
      if (message.version !== PHONE_VERSION) return location.reload();
      this.line = message.line;
      for (const chat of this.open.values()) void this.do({ type: 'open', chat }).catch(() => {});
      for (const go of this.waiting.splice(0)) go();
    }
    if (message.type === 'closed') this.open.delete(keyOf(message.chat));
    if (message.type === 'removed') return this.end();
    this.on.heard(message);
  }

  private end(): void {
    if (this.isOver) return;
    this.isOver = true;
    clearInterval(this.watching);
    this.reading?.abort();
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
    /** The Mac may have it, but nobody said so. */
    let isUnknown = false;
    for (const end = Date.now() + (what.type === 'newProject' ? PROJECT_MS : TRIES_MS); ;) {
      let answer: Answer | undefined;
      try {
        answer = await answerOf(await this.door.ask('/api/do', { page: this.page, key, what }));
      } catch (err) {
        if (err instanceof NotAdded) throw err;
      }
      if (answer?.status === 200) return answer.value;
      // The line is a new one, which comes with "hello".
      const isLost = answer?.status === 409;
      if (answer && !isLost && answer.status < 500) throw new Error(answer.error ?? 'That didn’t work');
      isUnknown ||= !isLost;
      if (Date.now() > end || this.isOver) throw new Error(isUnknown ? `${NOBODY} That may have arrived all the same, so look before you do it again.` : NOBODY);
      if (isLost) await Promise.race([new Promise<void>((r) => this.waiting.push(r)), sleep(2 * PAUSE_MS)]);
      else await sleep(PAUSE_MS);
    }
  }
}

export const keyOf = ({ window, chat }: ChatRef): string => `${window} ${chat}`;
