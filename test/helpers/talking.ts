import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import { folder } from './deskMain';

export interface Talking {
  settings: { whisperModel: string; bargeIn: boolean };
  /** Before the programs of this computer. */
  PATH: string;
  /** Each program that was started, with what it was told. */
  log(): string;
}

/** What talking needs, in this folder and without a sound: one sentence is said, and then it is quiet. */
export function talkingIn(dir: string, sentence: string): Talking {
  const log = path.join(dir, 'log');
  const program = (name: string, ...lines: string[]) => fs.writeFileSync(path.join(dir, name), ['#!/bin/sh', `echo "${name} $*" >> "${log}"`, ...lines, ''].join('\n'), { mode: 0o755 });
  // The first recording is of the noise in the room.
  program('rec', `for f in "$@"; do case "$f" in *.wav) head -c 40000 /dev/zero > "$f";; esac; done`, `case "$*" in *utt-1.wav*|*calibrate*|*version*) exit 0;; esac`, 'exec sleep 20');
  program('sox', 'echo "Maximum amplitude:     0.004" >&2', 'echo "RMS     amplitude:     0.001" >&2');
  program('whisper-cli', `echo "${sentence}"`);
  program('say');
  const model = path.join(dir, 'model.bin');
  fs.writeFileSync(model, '');
  return {
    // Without `bargeIn`, the helper for that stays out of it: it would use the real microphone.
    settings: { whisperModel: model, bargeIn: false },
    PATH: `${dir}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH}`,
    log: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''),
  };
}

/** The same for this process. */
export function talking(t: TestContext, sentence: string): Talking {
  const it = talkingIn(folder(t), sentence);
  const { platform, env } = process;
  const before = env.PATH;
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  env.PATH = it.PATH;
  t.after(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    env.PATH = before;
  });
  return it;
}
