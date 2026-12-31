import { PHONE_VERSION, type ChatRef, type FromPhone, type RunRef, type ToPhone, type Watched } from '@antiphon/shared/phone/messages';
import { hashOf, makeKeys, publicHalf, signed, type Me } from './key';

/** The Mac says every 15 seconds that it is there. */
const SILENT_MS = 40_000;
/** So long a message is tried again, when the phone is in a tunnel or the Mac just hands over to another window. */
const TRIES_MS = 60_000;
/** Something is started, or a project has to open first, in a window that starts Antiphon. */
const START_TRIES_MS = 3 * 60_000;
const PAUSE_MS = 1000;
/** iOS stops everything of a page in the background, and doesn't say that its connection is gone. */
const AWAY_MS = 3000;
/** The Mac answers in half of this. What takes longer was lost on the way, and is sent again. */
const ANSWERS_MS = 20_000;
/** Starting a chat, a project or a run can take a while. */
const STARTS_MS = 100_000;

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
  const wanted = json({ code, name, key: await publicHalf(keys) });
  // The code counts once, but the same key may ask again, if the answer was lost.
  for (let tries = 1; ; tries++) {
    const answer = await ask('/api/pair', wanted)
      .then(answerOf)
      .catch(() => undefined);
    if (answer?.status === 200) return { id: answer.id as string, keys };
    if ((answer && answer.status < 500) || tries >= 5) throw new Error(answer?.error ?? NOBODY);
    await sleep(PAUSE_MS);
  }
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
  async ask(path: string, body?: unknown, signal = AbortSignal.timeout(ANSWERS_MS)): Promise<Response> {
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
      const text = [location.host, it.challenge, n, options.method, path, await hashOf('body' in options ? options.body : '')].join('\n');
      const headers = { ...('headers' in options && options.headers), Antiphon: `${it.session}.${n}.${await signed(this.me, text)}` };
      const res = await ask(path, { ...options, headers, signal });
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
  /** The chats and runs that are open, which a new line has to open again. */
  private readonly open = new Map<string, ChatRef | RunRef>();
  private readonly opening = new Map<string, Promise<unknown>>();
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
      this.opening.clear();
      for (const ref of this.open.values()) void this.openAgain(ref);
      for (const go of this.waiting.splice(0)) go();
    }
    if (message.type === 'closed') this.open.delete(keyOf(message.run ?? message.chat));
    if (message.type === 'removed') return this.end();
    this.on.heard(message);
  }

  /** On a new line. What is done in the chat waits for this. */
  private openAgain(ref: ChatRef | RunRef): Promise<unknown> {
    const key = keyOf(ref);
    let opening = this.opening.get(key);
    if (!opening) {
      opening = this.do({ type: 'open', ...watched(ref) }).catch(() => {});
      this.opening.set(key, opening);
      void opening.then(() => this.opening.get(key) === opening && this.opening.delete(key));
    }
    return opening;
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
    const ref = what.type === 'open' || what.type === 'leave' || what.type === 'do' ? (what.run ?? what.chat) : undefined;
    if (what.type === 'open') this.open.set(keyOf(ref!), ref!);
    if (what.type === 'leave') this.open.delete(keyOf(ref!));
    const key = newId();
    /** The Mac may have it, but nobody said so. */
    let isUnknown = false;
    const starts = what.type === 'newChat' || what.type === 'newProject' || what.type === 'resume';
    const into = what.type === 'do' ? ref : undefined;
    // What is in front now is no news later.
    const triesMs = what.type === 'sees' ? 0 : starts ? START_TRIES_MS : TRIES_MS;
    for (const end = Date.now() + triesMs; ;) {
      let answer: Answer | undefined;
      // The user opened it again meanwhile, or left it.
      if (what.type === 'leave' && this.open.has(keyOf(ref!))) return undefined;
      if (what.type === 'open' && this.open.get(keyOf(ref!)) !== ref) return undefined;
      if (into) await this.opening.get(keyOf(into));
      try {
        answer = await answerOf(await this.door.ask('/api/do', { page: this.page, key, what }, AbortSignal.timeout(starts ? STARTS_MS : ANSWERS_MS)));
      } catch (err) {
        if (err instanceof NotAdded) throw err;
      }
      if (answer?.status === 200) return answer.value;
      // The line is a new one, which comes with "hello".
      const isLost = answer?.status === 409;
      /** Nor does it know the chat on that line yet. */
      const isShut = answer?.why === 'chat' && !!into && this.open.has(keyOf(into));
      const maybe = isUnknown ? ' That may have arrived all the same, so look before you do it again.' : '';
      if (answer && answer.status < 500 && !(isLost && (isShut || answer.why !== 'chat'))) throw new Error((answer.error ?? 'That didn’t work') + maybe);
      // 503: nobody was there to take it.
      isUnknown ||= !isLost && answer?.status !== 503;
      if (Date.now() > end || this.isOver) throw new Error(NOBODY + maybe);
      if (isShut) await Promise.all([this.openAgain(into!), sleep(PAUSE_MS / 10)]);
      else if (isLost) await Promise.race([new Promise<void>((r) => this.waiting.push(r)), sleep(2 * PAUSE_MS)]);
      else await sleep(PAUSE_MS);
    }
  }
}

export const keyOf = (ref: ChatRef | RunRef): string => ('run' in ref ? `${ref.window} run ${ref.run}` : `${ref.window} ${ref.chat}`);
/** How a message names it. */
export const watched = (ref: ChatRef | RunRef): Watched => ('run' in ref ? { run: ref } : { chat: ref });
