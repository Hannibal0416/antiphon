import type { JsonFile } from './files';

/** What Electron offers for it. Its key is in the Keychain. */
export interface Safe {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
}

/** Tokens and keys. The file is useless without the key in the Keychain. */
export class SecretFile {
  constructor(
    private readonly file: JsonFile<Record<string, string>>,
    private readonly safe: Safe,
  ) {}

  get(key: string): string | undefined {
    const kept = this.file.now[key];
    if (kept === undefined) return undefined;
    this.check();
    return this.safe.decryptString(Buffer.from(kept, 'base64'));
  }

  store(key: string, value: string): void {
    this.check();
    this.file.change({ [key]: this.safe.encryptString(value).toString('base64') });
  }

  delete(key: string): void {
    // JSON leaves out what is undefined.
    if (this.file.now[key] !== undefined) this.file.change({ [key]: undefined as unknown as string });
  }

  private check(): void {
    if (!this.safe.isEncryptionAvailable()) throw new Error('the Keychain can’t be used, so nothing secret can be kept');
  }
}
