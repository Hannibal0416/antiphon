import { createECDH, createCipheriv, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';
import type { PushAddress } from '@antiphon/shared/phone/messages';
import { readJson, writeJson } from '../live/files';

/** Those of the browsers. The Mac sends to nobody else, whatever a phone says. */
const SERVICES = /^https:\/\/(?:[\w-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com)\/[\w\-./:=%~+]+$/;
/** The service wants to know who sends, for when something goes wrong. */
const CONTACT = 'https://github.com/Hannibal0416/antiphon';
const TOKEN_MS = 12 * 60 * 60_000;
const TAKES_MS = 15_000;
/** The whole of it is one record, of at most this size. */
const RECORD = 4096;

const from64 = (text: string) => Buffer.from(text, 'base64url');
const to64 = (data: Uint8Array | string) => Buffer.from(data).toString('base64url');

/** Undefined if a phone can't be reached there. */
export function addressFrom(asked: unknown): PushAddress | undefined {
  const { endpoint, key, secret } = (asked ?? {}) as Partial<PushAddress>;
  if (typeof endpoint !== 'string' || typeof key !== 'string' || typeof secret !== 'string') return undefined;
  if (endpoint.length > 1000 || !SERVICES.test(endpoint) || key.length > 100 || secret.length > 40) return undefined;
  if (from64(key).length !== 65 || from64(key)[0] !== 4 || from64(secret).length !== 16) return undefined;
  const mine = createECDH('prime256v1');
  mine.generateKeys();
  try {
    mine.computeSecret(from64(key));
  } catch {
    // It isn't on the curve, so nothing could be encrypted for it.
    return undefined;
  }
  return { endpoint, key, secret };
}

/** Encrypted for one browser, as RFC 8291 has it: the service that brings it can't read it. */
export function encrypted(to: PushAddress, text: string, { own = randomBytes(32), salt = randomBytes(16) } = {}): Buffer {
  const mine = createECDH('prime256v1');
  mine.setPrivateKey(own);
  const [theirs, ours] = [from64(to.key), mine.getPublicKey()];
  const derive = (key: Uint8Array, by: Uint8Array, info: Uint8Array, length: number) => Buffer.from(hkdfSync('sha256', key, by, info, length));
  const about = (name: string) => Buffer.from(`Content-Encoding: ${name}\0`);
  const shared = derive(mine.computeSecret(theirs), from64(to.secret), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32);
  const cipher = createCipheriv('aes-128-gcm', derive(shared, salt, about('aes128gcm'), 16), derive(shared, salt, about('nonce'), 12));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD);
  // The 2 says that this record is the last one.
  return Buffer.concat([salt, size, Buffer.from([ours.length]), ours, cipher.update(text, 'utf8'), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
}

interface Keys {
  x: string;
  y: string;
  d: string;
}

/** How it went. gone: that browser wants no more alerts, or isn't there any more. refused: this one won't go out later either. */
export type Sent = 'sent' | 'gone' | { refused: string };

/** Brings an alert to a phone through the service of its browser, for which this Mac has a key of its own. Nobody else runs anything for it. */
export class Push {
  private kept: Keys | undefined;

  constructor(private readonly file: string) {}

  /** The same one for all windows of the Mac, and for all phones. Made when it is asked for the first time. */
  private get keys(): Keys {
    this.kept ??= readJson<Keys>(this.file);
    if (!this.kept?.d) {
      const { x, y, d } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
      this.kept = { x: x!, y: y!, d: d! };
      writeJson(this.file, this.kept);
    }
    return this.kept;
  }

  /** What a browser is told, so that it takes alerts only from this Mac. */
  get publicKey(): string {
    const { x, y } = this.keys;
    return to64(Buffer.concat([Buffer.from([4]), from64(x), from64(y)]));
  }

  /** Says who sends, for this service only. */
  private token(endpoint: string): string {
    const part = (it: object) => to64(JSON.stringify(it));
    const text = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor((Date.now() + TOKEN_MS) / 1000), sub: CONTACT })}`;
    const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', ...this.keys }, format: 'jwk' });
    return `${text}.${to64(sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }))}`;
  }

  /** `topic`: a newer one about the same takes the place of one that wasn't brought yet. `keeps`: so many seconds it is worth bringing. */
  async send(to: PushAddress, message: object, { topic, keeps }: { topic: string; keeps: number }): Promise<Sent> {
    const res = await fetch(to.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `vapid t=${this.token(to.endpoint)}, k=${this.publicKey}`,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(keeps),
        Urgency: 'high',
        Topic: topic,
      },
      body: new Uint8Array(encrypted(to, JSON.stringify(message))),
      redirect: 'error',
      signal: AbortSignal.timeout(TAKES_MS),
    });
    if (res.status === 404 || res.status === 410) return 'gone';
    if (res.ok) return 'sent';
    const why = `${new URL(to.endpoint).host} answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`;
    if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) return { refused: why };
    throw new Error(why);
  }
}
