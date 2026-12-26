import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { toolEnv } from '../config';

// Whisper's output for silence or non-speech, e.g. "[BLANK_AUDIO]", "(music)".
const NOISE_ONLY = /^(\s*(\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪+))*\s*$/;
// Phrases Whisper commonly invents from background noise.
const HALLUCINATIONS = new Set([
  'you',
  'thank you',
  'thanks',
  'thank you very much',
  'thanks for watching',
  'thank you for watching',
  'bye',
  'so',
  'uh',
  'um',
  'hmm',
  '谢谢',
  '谢谢观看',
  '字幕',
  'ご視聴ありがとうございました',
]);

function isNoise(text: string): boolean {
  if (NOISE_ONLY.test(text)) return true;
  const norm = text
    .toLowerCase()
    .replace(/[.,!?。，！？…\s]+/g, ' ')
    .trim();
  return norm === '' || HALLUCINATIONS.has(norm);
}

export function transcribe(wavPath: string, modelPath: string, language: string): Promise<string> {
  if (!fs.existsSync(modelPath)) {
    return Promise.reject(new Error(`Whisper model not found at ${modelPath}`));
  }
  const threads = Math.max(2, Math.min(8, os.cpus().length - 2));
  const args = ['-m', modelPath, '-f', wavPath, '-l', language, '-nt', '-np', '-t', String(threads)];
  return new Promise((resolve, reject) => {
    execFile('whisper-cli', args, { env: toolEnv(), maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return reject(new Error('`whisper-cli` not found. Install it with: brew install whisper-cpp'));
        }
        return reject(new Error(`whisper-cli failed: ${stderr || err.message}`));
      }
      const text = stdout.replace(/\s+/g, ' ').trim();
      resolve(isNoise(text) ? '' : text);
    });
  });
}
