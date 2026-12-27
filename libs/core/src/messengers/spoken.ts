import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { errMessage } from '../util';
import type { Clip, Clips } from '../voice/clips';
import { MAX_TEXT, type Reply } from '@antiphon/shared/messengers/api';

/** Longer ones are left alone: nobody means them for an agent. */
const MAX_SECONDS = 5 * 60;
const MAX_HEARD = 50;

/** The voice messages of one messenger. */
export class Spoken {
  /** What was said. Each is only listened to once, as replies are looked for every few seconds. */
  private readonly heard = new Map<string, string>();

  constructor(
    private readonly name: string,
    private readonly clips: Clips,
    private readonly get: typeof fetch,
    private readonly log: (text: string) => void = () => {},
  ) {}

  speak(text: string, as?: 'ogg' | 'm4a'): Promise<Clip | undefined> {
    return this.clips.speak(text, as);
  }

  /** For what is posted without a voice too: then the user can at least find out why there is none. */
  readonly failed = (err: unknown): undefined => void this.log(`without a voice: ${errMessage(err)}`);

  /** `address` is only asked for if it wasn't heard before. `headers` go along to it. */
  async listen(id: string, seconds: number, address: () => Promise<string>, headers?: Record<string, string>): Promise<Reply> {
    try {
      let text = this.heard.get(id);
      if (text === undefined) {
        if (seconds > MAX_SECONDS) throw new Error(`the voice message is longer than ${MAX_SECONDS / 60} minutes`);
        text = (await this.clips.hear(await this.load(await address(), headers))).slice(0, MAX_TEXT);
        this.heard.set(id, text);
        if (this.heard.size > MAX_HEARD) this.heard.delete(this.heard.keys().next().value!);
      }
      return { text, spoken: true };
    } catch (err) {
      this.log(`a voice message was not understood: ${errMessage(err)}`);
      return { text: '', spoken: true, problem: errMessage(err) };
    }
  }

  private async load(address: string, headers?: Record<string, string>): Promise<Uint8Array> {
    try {
      const r = await this.get(address, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error();
      return new Uint8Array(await r.arrayBuffer());
    } catch {
      // The address can hold a token, so nothing of the error is shown.
      throw new Error(`the voice message could not be loaded from ${this.name}`);
    }
  }
}

/** Nobody says the hyphen of "billing-expert". */
export function hasWord({ text, spoken }: Reply, word: string): boolean {
  const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return spoken ? bare(text).includes(bare(word)) : text.toLowerCase().includes(word.toLowerCase());
}

export const voiceFile = ({ sound }: Clip) => ({ data: sound, file: 'voice.ogg', type: 'audio/ogg' });
/** A picture that this Mac made. */
export const pictureFile = (path: string) => ({ data: new Uint8Array(fs.readFileSync(path)), file: 'antiphon.jpg', type: 'image/jpeg' });

/** A form with a file in it. Made here, as it also has to go through curl. */
export function formWith(fields: Record<string, unknown>, name: string, { data, file, type }: { data: Uint8Array; file: string; type: string }): { type: string; body: Uint8Array<ArrayBuffer> } {
  const line = `antiphon-${randomUUID()}`;
  const parts = Object.entries(fields).map(([key, v]) => `--${line}\r\ncontent-disposition: form-data; name="${key}"\r\n\r\n${typeof v === 'string' ? v : JSON.stringify(v)}\r\n`);
  const start = `${parts.join('')}--${line}\r\ncontent-disposition: form-data; name="${name}"; filename="${file}"\r\ncontent-type: ${type}\r\n\r\n`;
  return { type: `multipart/form-data; boundary=${line}`, body: new Uint8Array(Buffer.concat([Buffer.from(start), data, Buffer.from(`\r\n--${line}--\r\n`)])) };
}
