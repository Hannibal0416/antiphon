import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Duplex } from './duplex';
import { safeUnlink } from './recorder';

export interface SpeakOptions {
  voice: string;
  rate: number;
}

/**
 * Speaks queued sentences one at a time with macOS `say`. Queueing per
 * sentence lets speech start before Claude finishes, and `cancel()` stops
 * immediately. While the duplex is on, it plays them, so that the
 * microphone doesn't hear them.
 */
export class Speaker extends EventEmitter {
  private queue: string[] = [];
  private current: string | undefined;
  /** What was said last; a microphone may still pick it up. */
  private previous = '';
  /** The user is talking, so Claude waits. */
  private held = false;
  private readonly procs = new Set<ChildProcess>();
  private sayingItself: ChildProcess | undefined;
  /** The next sentence is prepared while one plays, so there is no gap. */
  private prepared: { sentence: string; file: Promise<string | undefined> } | undefined;
  private turn = 0;
  private files = 0;
  private dir: string | undefined;

  constructor(
    private opts: SpeakOptions,
    private readonly duplex: Pick<Duplex, 'ready' | 'play' | 'pause' | 'resume' | 'stopPlaying'>,
  ) {
    super();
  }

  setOptions(opts: SpeakOptions): void {
    this.opts = opts;
  }

  /** Whether the user would hear it. */
  get canSpeak(): boolean {
    return true;
  }

  get speaking(): boolean {
    return this.current !== undefined || this.queue.length > 0;
  }

  /** Speaking in a way that the microphone hears. */
  get audible(): boolean {
    return this.sayingItself !== undefined;
  }

  /** What is being said, and what was said just before. */
  get words(): string {
    return `${this.previous} ${this.current ?? ''}`;
  }

  enqueue(sentence: string): void {
    if (!sentence.trim()) return;
    this.queue.push(sentence);
    if (this.current === undefined) this.next();
    else this.prepare();
  }

  /** Falls silent until `release` or `cancel`. */
  hold(): void {
    if (this.held) return;
    this.held = true;
    if (this.current !== undefined) this.duplex.pause();
  }

  /** Goes on where it stopped. */
  release(): void {
    if (!this.held) return;
    this.held = false;
    if (this.current !== undefined) this.duplex.resume();
    else if (this.queue.length) this.next();
  }

  cancel(): void {
    this.turn++;
    this.queue = [];
    this.held = false;
    this.dropPrepared();
    if (this.current !== undefined) this.previous = this.current;
    this.current = this.sayingItself = undefined;
    for (const p of this.procs) p.kill('SIGTERM');
    this.duplex.stopPlaying();
    this.emit('idle');
  }

  /** Resolves when everything queued has been spoken (or cancelled). */
  drain(): Promise<void> {
    if (!this.speaking) return Promise.resolve();
    return new Promise((resolve) => this.once('idle', resolve));
  }

  private next(): void {
    if (this.held) return;
    const sentence = this.queue.shift();
    if (sentence === undefined) {
      this.emit('idle');
      return;
    }
    this.current = sentence;
    const turn = this.turn;
    this.emit('busy');
    void this.speak(sentence, turn).then(() => {
      if (turn !== this.turn) return; // cancelled
      this.previous = sentence;
      this.current = undefined;
      this.next();
    });
  }

  private async speak(sentence: string, turn: number): Promise<void> {
    if (this.duplex.ready) {
      const file = await (this.prepared?.sentence === sentence ? this.prepared.file : this.render(sentence));
      this.prepared = undefined;
      if (turn !== this.turn) return void (file && safeUnlink(file));
      this.prepare();
      if (file) {
        const playing = this.duplex.play(file);
        // The user started talking while it was being prepared.
        if (this.held) this.duplex.pause();
        const played = await playing;
        safeUnlink(file);
        if (played || turn !== this.turn) return;
      }
    }
    const proc = this.say(sentence, []);
    this.sayingItself = proc.child;
    await proc.done;
    if (this.sayingItself === proc.child) this.sayingItself = undefined;
  }

  private prepare(): void {
    const [sentence] = this.queue;
    if (sentence === undefined || this.prepared || !this.duplex.ready) return;
    this.prepared = { sentence, file: this.render(sentence) };
  }

  private dropPrepared(): void {
    void this.prepared?.file.then((file) => file && safeUnlink(file));
    this.prepared = undefined;
  }

  private async render(sentence: string): Promise<string | undefined> {
    this.dir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-'));
    const file = path.join(this.dir, `say-${++this.files}.wav`);
    const ok = await this.say(sentence, ['-o', file, '--file-format=WAVE', '--data-format=LEI16@48000']).done;
    if (ok) return file;
    safeUnlink(file);
    return undefined;
  }

  private say(sentence: string, more: string[]): { child: ChildProcess; done: Promise<boolean> } {
    const args = ['-r', String(this.opts.rate), ...more];
    if (this.opts.voice) args.push('-v', this.opts.voice);
    args.push('--', sentence);
    const child = spawn('say', args);
    this.procs.add(child);
    const done = new Promise<boolean>((resolve) => {
      const end = (ok: boolean) => {
        this.procs.delete(child);
        resolve(ok);
      };
      child.on('close', (code) => end(code === 0));
      child.on('error', (err) => {
        this.emit('error', err);
        end(false);
      });
    });
    return { child, done };
  }

  dispose(): void {
    this.cancel();
    this.removeAllListeners();
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
