/** Who this phone is for its Mac. The private half of the key can't be read, not even by this page: it can only sign. */
export interface Me {
  id: string;
  keys: CryptoKeyPair;
}

const CURVE = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };
const STORE = 'me';

const bytes = (text: string) => new TextEncoder().encode(text);
const base64url = (buffer: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

export const makeKeys = (): Promise<CryptoKeyPair> => crypto.subtle.generateKey(CURVE, false, ['sign', 'verify']) as Promise<CryptoKeyPair>;

export async function publicHalf({ publicKey }: CryptoKeyPair): Promise<{ x: string; y: string }> {
  const { x, y } = await crypto.subtle.exportKey('jwk', publicKey);
  return { x: x!, y: y! };
}

export const signed = async ({ keys }: Me, text: string): Promise<string> => base64url(await crypto.subtle.sign(SIGN, keys.privateKey, bytes(text)));
export const hashOf = async (text: string): Promise<string> => base64url(await crypto.subtle.digest('SHA-256', bytes(text)));

/** Kept for this very address, port and all. A page of another program on the same Mac can't get at it. */
async function kept<T>(mode: IDBTransactionMode, what: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const done = <R>(request: IDBRequest<R>) => new Promise<R>((resolve, reject) => ((request.onsuccess = () => resolve(request.result)), (request.onerror = () => reject(request.error))));
  const open = indexedDB.open('antiphon', 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  const db = await done(open);
  try {
    return await done(what(db.transaction(STORE, mode).objectStore(STORE)));
  } finally {
    db.close();
  }
}

export const readMe = (): Promise<Me | undefined> => kept<Me | undefined>('readonly', (store) => store.get(STORE));
export const keepMe = (me: Me): Promise<unknown> => kept('readwrite', (store) => store.put(me, STORE));
export const forgetMe = (): Promise<unknown> => kept('readwrite', (store) => store.delete(STORE));
