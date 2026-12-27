import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appName } from '../host';
import { toolEnv } from '../config';

const BYTES_PER_SECOND = 16000 * 2; // 16 kHz, mono, 16-bit
const MAX_UTTERANCE_SECONDS = 120;
const MAX_MANUAL_SECONDS = 300;
const WAV_HEADER_BYTES = 44;

export interface RecordOptions {
  silenceSeconds: number;
  /** Level that starts a recording. */
  startThreshold: string;
  /**
   * Level that counts as "you stopped talking". Lower than the start level, so
   * soft word endings and quiet syllables don't end the recording early.
   */
  stopThreshold: string;
  /** Give up (resolve null) if no speech starts within this time. */
  startTimeoutMs?: number;
}

export interface ManualRecordOptions {
  /** Tap to talk: record everything until `finish()`, ignoring pauses. */
  manual: true;
  /** Checked just before recording starts, in case the user already tapped again. */
  wanted: () => boolean;
}

/**
 * sox duration in seconds. It must contain a decimal point: sox's silence
 * effect reads a bare integer like "2" as a number of *samples*, which ends
 * the recording at the first tiny dip in volume.
 */
export function seconds(value: number): string {
  return value.toFixed(2);
}

export interface Thresholds {
  start: string;
  stop: string;
}

/** Stop level for a given start level: ~55% of it, but not below 0.4%. */
export function stopFor(start: string): string {
  const m = /^([0-9.]+)%$/.exec(start.trim());
  if (!m) return start; // dB or other formats: use as-is
  return `${Math.max(0.4, parseFloat(m[1]) * 0.55).toFixed(2)}%`;
}

/**
 * Records one utterance with sox: starts writing at the first sound and stops
 * after `silenceSeconds` of quiet. Resolves with the WAV path, or null if the
 * recording was cancelled or too short to be speech.
 */
export class Recorder {
  private proc: ChildProcess | undefined;
  private readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-'));
  private counter = 0;
  onDebug: ((message: string) => void) | undefined;

  get recording(): boolean {
    return this.proc !== undefined;
  }

  /**
   * Measures background noise for a moment and returns a sox threshold just
   * above it (e.g. "1.2%"). Mic levels vary a lot between machines, so a fixed
   * threshold is either deaf or triggers on every noise.
   */
  async calibrate(): Promise<Thresholds> {
    const file = path.join(this.dir, 'calibrate.wav');
    await run('rec', ['-q', '-c', '1', '-r', '16000', '-b', '16', file, 'trim', '0.0', '0.7']);
    const stats = await run('sox', [file, '-n', 'stat']);
    safeUnlink(file);
    const num = (label: string) => {
      const m = new RegExp(`${label}:\\s+([0-9.]+)`).exec(stats);
      return m ? parseFloat(m[1]) : NaN;
    };
    const rms = num('RMS\\s+amplitude');
    const peak = num('Maximum amplitude');
    if (!Number.isFinite(rms) || !Number.isFinite(peak)) return { start: '2%', stop: '1%' };
    if (peak === 0) {
      throw new Error(`The microphone is sending pure silence. Allow ${appName()} under System Settings → Privacy & Security → Microphone, then restart it.`);
    }
    const pct = Math.min(6, Math.max(0.5, Math.max(rms * 4, peak * 1.2) * 100));
    // Stop level: comfortably above the background hum, well below the start level.
    const stopPct = Math.min(pct * 0.7, Math.max(0.4, rms * 2 * 100, pct * 0.5));
    const t = { start: `${pct.toFixed(1)}%`, stop: `${stopPct.toFixed(2)}%` };
    this.onDebug?.(`Background noise: rms ${(rms * 100).toFixed(2)}%, peak ${(peak * 100).toFixed(2)}% → start at ${t.start}, stop below ${t.stop}.`);
    return t;
  }

  async record(opts: RecordOptions | ManualRecordOptions): Promise<string | null> {
    // A previous recording that is still shutting down: wait for it to finish.
    if (this.proc) {
      const old = this.proc;
      this.cancel();
      await new Promise<void>((resolve) => {
        if (old.exitCode !== null || old.signalCode !== null) resolve();
        else old.once('close', () => resolve());
      });
    }
    if ('manual' in opts && !opts.wanted()) return null;
    return this.recordOnce(opts);
  }

  private recordOnce(opts: RecordOptions | ManualRecordOptions): Promise<string | null> {
    const file = path.join(this.dir, `utt-${++this.counter}.wav`);
    const args = ['-q', '-c', '1', '-r', '16000', '-b', '16', file];
    if ('manual' in opts) {
      args.push('trim', '0', seconds(MAX_MANUAL_SECONDS));
    } else {
      args.push(
        // Wait for 0.15 s above the threshold to start; stop after the pause.
        'silence',
        '1',
        '0.15',
        opts.startThreshold,
        '1',
        seconds(opts.silenceSeconds),
        opts.stopThreshold,
        'trim',
        '0',
        seconds(MAX_UTTERANCE_SECONDS),
      );
    }
    const startTimeoutMs = 'manual' in opts ? undefined : opts.startTimeoutMs;

    return new Promise((resolve, reject) => {
      let cancelled = false;
      let stderr = '';
      const proc = spawn('rec', args, { env: toolEnv() });
      this.proc = proc;
      endWithUs(proc);
      (proc as ChildProcess & { cancel?: () => void }).cancel = () => {
        cancelled = true;
      };
      proc.stderr?.on('data', (d) => (stderr += d.toString()));
      let startTimer: NodeJS.Timeout | undefined;
      if (startTimeoutMs) {
        startTimer = setTimeout(() => {
          // sox writes only the header until speech starts.
          let size = 0;
          try {
            size = fs.statSync(file).size;
          } catch {
            // not created yet
          }
          if (size <= WAV_HEADER_BYTES && this.proc === proc) {
            cancelled = true;
            proc.kill('SIGTERM');
          }
        }, startTimeoutMs);
      }
      proc.on('error', (err) => {
        if (startTimer) clearTimeout(startTimer);
        this.proc = undefined;
        reject((err as NodeJS.ErrnoException).code === 'ENOENT' ? new Error('`rec` (sox) not found. Install it with: brew install sox') : err);
      });
      proc.on('close', (code, signal) => {
        if (signal) cancelled = true; // stopped before sox was ready, so there is no audio
        if (startTimer) clearTimeout(startTimer);
        if (this.proc === proc) this.proc = undefined;
        if (cancelled) {
          safeUnlink(file);
          return resolve(null);
        }
        if (code !== 0) {
          safeUnlink(file);
          return reject(new Error(`rec exited with code ${code}: ${stderr.trim()}`));
        }
        let size = 0;
        try {
          size = fs.statSync(file).size;
        } catch {
          return resolve(null);
        }
        // sox trims the trailing pause, so the file holds only the speech.
        // Drop clicks and coughs shorter than ~0.25 s (a quick "hello" is ~0.4 s).
        const minBytes = WAV_HEADER_BYTES + BYTES_PER_SECOND * 0.25;
        if (size < minBytes) {
          this.onDebug?.(`Ignored a very short sound (${((size - WAV_HEADER_BYTES) / BYTES_PER_SECOND).toFixed(2)} s).`);
          safeUnlink(file);
          return resolve(null);
        }
        resolve(file);
      });
    });
  }

  /** End the recording now and keep it (sox closes the file properly on SIGINT). */
  finish(): void {
    this.proc?.kill('SIGINT');
  }

  cancel(): void {
    const proc = this.proc as (ChildProcess & { cancel?: () => void }) | undefined;
    if (!proc) return;
    proc.cancel?.();
    proc.kill('SIGTERM');
  }

  dispose(): void {
    this.cancel();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Runs a sox tool and resolves with its stderr (where `stat` prints). */
function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const p = spawn(cmd, args, { env: toolEnv() });
    p.stderr.on('data', (d) => (stderr += d.toString()));
    p.on('error', (err) => reject((err as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(`\`${cmd}\` (sox) not found. Install it with: brew install sox`) : err));
    p.on('close', (code) => (code === 0 ? resolve(stderr) : reject(new Error(`${cmd} exited with code ${code}: ${stderr.trim()}`))));
  });
}

export function safeUnlink(file: string): void {
  try {
    fs.unlinkSync(file);
  } catch {
    // ignore
  }
}

/** The microphone must not stay on without a window. If this program is killed, another one sees the end of its input and stops the recording. */
function endWithUs(recording: ChildProcess): void {
  if (!recording.pid) return;
  const guard = spawn('/bin/sh', ['-c', `read -r _; kill ${recording.pid}`], { stdio: ['pipe', 'ignore', 'ignore'] });
  guard.on('error', () => {});
  guard.stdin!.on('error', () => {});
  recording.once('exit', () => guard.kill('SIGKILL'));
}
