import { createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, scrypt, sign, verify, type KeyObject } from 'node:crypto';
import { CODE_MS, CODE_TRIES, LETTERS, cleanCode, isSame, keyFrom, newCode, type PublicKey } from '../tailnet/keys';

/**
 * How two laptops get to know each other. One shows a code, and the user types it into the other. Neither says it: each proves
 * that it knows it, and with that hands over the public half of its key. From then on, both sign each connection.
 *
 * A phone only has to prove who it is. Here the other side has to as well: another account on that Mac could take the port while
 * Tailscale leads there, and would get what the user types into a terminal.
 */

/** What this laptop proves itself with. `text` is how it is kept, in the Keychain. */
export interface OwnKey {
  key: KeyObject;
  open: PublicKey;
  text: string;
}
export function ownKey(kept?: string): OwnKey {
  const key = kept ? createPrivateKey(kept) : generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const { x, y } = createPublicKey(key).export({ format: 'jwk' });
  return { key, open: { x: x!, y: y! }, text: key.export({ format: 'pem', type: 'pkcs8' }).toString() };
}

/** Long enough that nobody tries all codes with what they overheard, and short enough that nobody waits for it. */
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const secretOf = (code: string) => new Promise<Buffer>((resolve, reject) => scrypt(code, 'antiphon laptop', 32, COST, (err, key) => (err ? reject(err) : resolve(key))));
const textOf = (key: PublicKey) => `${key.x}.${key.y}`;

/** What the one who knocks sends. `host` is where it goes, such as "my-mac.tail1234.ts.net:47620", so it counts nowhere else. */
export interface Ask {
  name: string;
  key: PublicKey;
  nonce: string;
  proof: string;
}
export interface Answer {
  /** What it is called there from now on. */
  id: string;
  mac: string;
  key: PublicKey;
  proof: string;
}

type About = { host: string; ask: Pick<Ask, 'name' | 'key' | 'nonce'> };
const proofOf = (secret: Buffer, ...parts: string[]) => createHmac('sha256', secret).update(parts.join('\n')).digest('base64url');
const askProof = (secret: Buffer, { host, ask }: About) => proofOf(secret, 'ask', host, ask.name, textOf(ask.key), ask.nonce);
const answerProof = (secret: Buffer, { host, ask }: About, a: Omit<Answer, 'proof'>) => proofOf(secret, 'answer', host, textOf(ask.key), ask.nonce, a.id, a.mac, textOf(a.key));

/** The code that the user sees: the last letter says at which of our ports the other laptop has to knock. */
export const withPort = (code: string, port: number): string => code + LETTERS[port];

/** What the user typed. Undefined if it can't be a code. */
export function readCode(typed: string): { code: string; port: number } | undefined {
  const all = cleanCode(typed);
  const port = LETTERS.indexOf(all.at(-1) ?? '');
  return all.length === 11 && port >= 0 && port < 10 ? { code: all.slice(0, -1), port } : undefined;
}

/** The side on which the user types the code. */
export async function askWith(code: string, host: string, ask: Pick<Ask, 'name' | 'key'>): Promise<{ ask: Ask; check(answer: unknown): Answer | undefined }> {
  const secret = await secretOf(code);
  const about = { host, ask: { ...ask, nonce: randomBytes(32).toString('base64url') } };
  return {
    ask: { ...about.ask, proof: askProof(secret, about) },
    /** Undefined if whoever answered doesn't know the code. */
    check(answer) {
      const a = answer as Partial<Answer> | undefined;
      if (typeof a?.id !== 'string' || typeof a.mac !== 'string' || typeof a.proof !== 'string' || !keyFrom(a.key)) return undefined;
      return isSame(a.proof, answerProof(secret, about, a as Answer)) ? (a as Answer) : undefined;
    },
  };
}

/** The side that shows the code. It is only in the memory of the app. */
export class Pairing {
  private code: { secret: Promise<Buffer>; until: number; wrong: number; /** Whom it added. One that missed the answer may ask again. */ used?: { key: string; id: string } } | undefined;

  constructor(
    private readonly o: {
      mac(): string;
      key(): PublicKey;
      /** Keeps the other laptop, and gives back what it is called from now on. */
      add(name: string, key: PublicKey): string;
      now?(): number;
    },
  ) {}

  /** Counts for one laptop, and takes the place of the one before. */
  begin(): { code: string; until: number } {
    const code = newCode();
    const until = this.now() + CODE_MS;
    this.code = { secret: secretOf(code), until, wrong: 0 };
    return { code, until };
  }

  get hasCode(): boolean {
    return !!this.code && !this.code.used && this.now() <= this.code.until;
  }

  drop(): void {
    this.code = undefined;
  }

  /** Undefined if the code doesn't count, or not any more. */
  async answer(asked: unknown, host: string): Promise<Answer | undefined> {
    const a = asked as Partial<Ask> | undefined;
    if (typeof a?.name !== 'string' || a.name.length > 200 || typeof a.nonce !== 'string' || a.nonce.length > 100 || typeof a.proof !== 'string' || !keyFrom(a.key)) return undefined;
    const ask: Ask = { name: a.name, nonce: a.nonce, proof: a.proof, key: { x: a.key!.x, y: a.key!.y } };
    const { code } = this;
    if (!code) return undefined;
    const secret = await code.secret;
    // Another code, or several who tried at the same moment.
    if (this.code !== code || this.now() > code.until || code.wrong >= CODE_TRIES) return undefined;
    if (!isSame(ask.proof, askProof(secret, { host, ask }))) {
      code.wrong++;
      return undefined;
    }
    if (code.used && code.used.key !== textOf(ask.key)) return undefined;
    code.used ??= { key: textOf(ask.key), id: this.o.add(ask.name, ask.key) };
    const answer = { id: code.used.id, mac: this.o.mac(), key: this.o.key() };
    return { ...answer, proof: answerProof(secret, { host, ask }, answer) };
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }
}

// ------------------------------------------------------- each connection

/** What both sign: what for, where it goes, who knocks, and a random number of each side. `who` signs, so neither can send back what it got. */
const signed = (who: 'guest' | 'host', o: Link) => Buffer.from([o.way === 'stream' ? 'antiphon laptop stream' : 'antiphon laptop', who, o.host, o.id, o.theirs, o.ours].join('\n'));
/** `theirs` = the number of the one who knocks, `ours` = the one of the laptop with the projects. */
export interface Link {
  /** Undefined for the one with the messages. A stream is for what would hold them up. */
  way?: 'stream';
  host: string;
  id: string;
  theirs: string;
  ours: string;
}

export const signLink = (who: 'guest' | 'host', o: Link, key: KeyObject): string => sign('sha256', signed(who, o), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');

export function isSigned(who: 'guest' | 'host', o: Link, key: PublicKey, proof: unknown): boolean {
  const it = keyFrom(key);
  return !!it && typeof proof === 'string' && verify('sha256', signed(who, o), { key: it, dsaEncoding: 'ieee-p1363' }, Buffer.from(proof, 'base64url'));
}
