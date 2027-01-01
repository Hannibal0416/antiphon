import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { run } from '../board/gh';
import { toolEnv, type VoiceConfig } from '../config';
import { host } from '../host';
import { oggOf } from './ogg';
import { SpeechChunker } from '@antiphon/shared/voice/speechText';
import { transcribe } from './transcriber';

/** About two minutes. Nobody listens to more, and the text comes along anyway. */
const MAX_SPOKEN = 1500;
/** That took 14 seconds on a busy Mac. */
const MAX_MS = 90_000;

const RATE = 48_000;
/** Discord shows no more. */
const MAX_POINTS = 256;

export interface Clip {
  /** An Ogg Opus file, which is a voice message in Discord and Telegram, or an .m4a. */
  sound: Uint8Array;
  seconds: number;
  /** How loud it is over time, to draw it. One byte for each tenth of a second, or longer. */
  shape: Uint8Array;
}

/** Turns text into a voice message and back, on this Mac. */
export interface Clips {
  /** Undefined if there is nothing in it to say, such as only code. */
  speak(text: string, as?: 'ogg' | 'm4a'): Promise<Clip | undefined>;
  /** Ogg Opus, or an .m4a or .mp4. Empty if nothing was said. */
  hear(sound: Uint8Array): Promise<string>;
}

/** Both ways take programs of a Mac. */
function needsMac(): void {
  if (!host().app.has.voice || host().farVoice) throw new Error('voice messages work only if Antiphon runs on a Mac, and this project is on another computer. Write instead');
}

export const clips = (config: () => Pick<VoiceConfig, 'voice' | 'speechRate' | 'whisperModel' | 'language'>): Clips => ({
  speak: (text, as = 'ogg') =>
    inFolder(async (dir) => {
      needsMac();
      const words = speakable(text);
      if (!words) return undefined;
      const { voice, speechRate } = config();
      const [wav, file] = [path.join(dir, 'said.wav'), path.join(dir, `said.${as}`)];
      // The words go in on standard input, where other programs can't see them.
      const { code, stderr } = await run('say', ['-f', '-', '-o', wav, '--file-format=WAVE', `--data-format=LEI16@${RATE}`, '-r', String(speechRate), ...(voice ? ['-v', voice] : [])], {
        env: toolEnv(),
        input: words,
        ms: MAX_MS,
      });
      if (code !== 0) throw new Error(`the voice of this Mac gave no sound: ${stderr.trim() || code}`);
      const made = await run('/usr/bin/afconvert', [...(as === 'ogg' ? ['-f', 'caff', '-d', `opus@${RATE}`, '-b', '32000'] : ['-f', 'm4af', '-d', 'aac@44100']), '-c', '1', wav, file], {
        env: toolEnv(),
        ms: MAX_MS,
      });
      if (made.code !== 0) throw new Error(`the voice could not be made into a voice message: ${made.stderr.trim() || made.code}`);
      const sound = fs.readFileSync(file);
      return { sound: as === 'ogg' ? oggOf(sound) : new Uint8Array(sound), ...shapeOf(fs.readFileSync(wav)) };
    }),
  hear: (sound) =>
    inFolder(async (dir) => {
      needsMac();
      const { whisperModel, language } = config();
      // sox can't open these, and not every macOS can open Ogg.
      const isMp4 = Buffer.from(sound.subarray(4, 8)).toString('latin1') === 'ftyp';
      const [file, wav] = [path.join(dir, isMp4 ? 'heard.mp4' : 'heard.ogg'), path.join(dir, 'heard.wav')];
      fs.writeFileSync(file, sound);
      const { code, stderr } = isMp4
        ? await run('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', file, wav], { env: toolEnv() })
        : await run('sox', ['-t', 'opus', file, '-r', '16000', '-c', '1', '-b', '16', wav], { env: toolEnv() });
      if (code === 'ENOENT') throw new Error('`sox` not found. Install it with: brew install sox');
      if (code !== 0) throw new Error(`the voice message could not be opened: ${stderr.trim() || code}`);
      return transcribe(wav, whisperModel, language);
    }),
});

/** Without code, tables and addresses, and cut at the end of a sentence. */
export function speakable(text: string): string {
  const chunker = new SpeechChunker();
  // Two brackets are a command for the voice, such as a pause of an hour.
  const sentences = [...chunker.push(`${text}\n`), ...chunker.flush()].map((s) => s.replace(/\[\[|\]\]/g, ' '));
  const kept: string[] = [];
  let length = 0;
  for (const s of sentences) {
    length += s.length;
    if (length > MAX_SPOKEN) return [...kept, ...(kept.length ? [] : [s.slice(0, MAX_SPOKEN)]), 'The rest is in the text.'].join('\n');
    kept.push(s);
  }
  return kept.join('\n');
}

function shapeOf(wav: Buffer): Pick<Clip, 'seconds' | 'shape'> {
  const at = wav.indexOf('data', 12, 'latin1') + 8;
  const samples = Math.floor((wav.length - at) / 2);
  const points = Math.min(MAX_POINTS, Math.max(1, Math.floor((samples / RATE) * 10)));
  const loud = Array.from({ length: points }, (_, i) => {
    let most = 0;
    for (let n = Math.floor((i * samples) / points); n < Math.floor(((i + 1) * samples) / points); n++) most = Math.max(most, Math.abs(wav.readInt16LE(at + 2 * n)));
    return most;
  });
  const max = Math.max(1, ...loud);
  return { seconds: samples / RATE, shape: Uint8Array.from(loud, (x) => Math.round((255 * x) / max)) };
}

async function inFolder<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-clip-'));
  try {
    return await work(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
