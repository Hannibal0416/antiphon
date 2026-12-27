import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { shipped } from '../host';
import { safeUnlink } from './recorder';

type Event = { event: 'ready' } | { event: 'speech' } | { event: 'played'; id: number } | { event: 'recorded'; id: number; found: boolean } | { event: 'error'; message: string };

/**
 * Speaks and listens at the same time, through native/voice-io.swift. It takes Claude's own voice
 * out of what the microphone hears, so the user can talk over Claude without headphones.
 */
export class Duplex {
  /** Someone started talking; the recording that was asked for goes on until they stop. */
  onSpeech: () => void = () => {};
  onDebug: (message: string) => void = () => {};
  ready = false;
  private proc: ChildProcess | undefined;
  private starting: Promise<boolean> | undefined;
  private dir: string | undefined;
  private lastId = 0;
  private playing: { id: number; done: (finished: boolean) => void } | undefined;
  private recording: { id: number; file: string; done: (file: string | null) => void } | undefined;
  /** It didn't work, so it isn't tried again in this conversation. */
  private broken = false;

  constructor(private readonly command = [shipped('dist', 'voice-io')]) {}

  /** Turns the microphone on. False if this Mac can't do it; then the caller has to manage without. */
  start(): Promise<boolean> {
    if (this.ready) return Promise.resolve(true);
    if (this.broken || !fs.existsSync(this.command[0])) return Promise.resolve(false);
    return (this.starting ??= this.launch().finally(() => (this.starting = undefined)));
  }

  /** A new conversation may try again. */
  reset(): void {
    this.broken = false;
  }

  stop(): void {
    this.proc?.stdin?.end();
    this.proc?.kill('SIGTERM');
    if (this.proc) this.ended(this.proc);
  }

  dispose(): void {
    this.stop();
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
  }

  /** Resolves when it was played, or stopped; false if the sound was lost, such as when headphones are put in. */
  play(file: string): Promise<boolean> {
    if (!this.ready) return Promise.resolve(false);
    const id = ++this.lastId;
    return new Promise((done) => {
      this.playing = { id, done };
      this.send({ cmd: 'play', id, file });
    });
  }

  pause(): void {
    this.send({ cmd: 'pause' });
  }

  resume(): void {
    this.send({ cmd: 'resume' });
  }

  stopPlaying(): void {
    const { playing } = this;
    this.playing = undefined;
    this.send({ cmd: 'stopPlaying' });
    playing?.done(true);
  }

  /** Records what is said next. Null if nothing was, or it was cancelled. */
  record(o: { silenceSeconds: number; timeoutMs?: number; start?: number }): Promise<string | null> {
    if (!this.ready) return Promise.resolve(null);
    this.cancelRecording();
    const id = ++this.lastId;
    this.dir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-'));
    const file = path.join(this.dir, `said-${id}.wav`);
    return new Promise((done) => {
      this.recording = { id, file, done };
      this.send({ cmd: 'record', id, file, silence: o.silenceSeconds, timeout: o.timeoutMs && o.timeoutMs / 1000, start: o.start });
    });
  }

  cancelRecording(): void {
    const { recording } = this;
    if (!recording) return;
    this.recording = undefined;
    this.send({ cmd: 'cancel' });
    recording.done(null);
  }

  private launch(): Promise<boolean> {
    const [bin, ...args] = this.command;
    const proc = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    const began = Date.now();
    proc.stdin.on('error', () => {}); // it ended; 'close' follows
    proc.stderr.on('data', (d: Buffer) => this.onDebug(`voice-io: ${d.toString().trim()}`));
    return new Promise((resolve) => {
      const giveUp = setTimeout(() => {
        this.onDebug('voice-io did not start in time.');
        this.broken = true;
        proc.kill('SIGKILL');
      }, 5000);
      createInterface({ input: proc.stdout }).on('line', (line) => {
        if (this.proc !== proc) return;
        let e: Event;
        try {
          e = JSON.parse(line) as Event;
        } catch {
          return;
        }
        if (e.event === 'ready') {
          clearTimeout(giveUp);
          this.ready = true;
          resolve(true);
        } else this.handle(e);
      });
      const over = () => {
        clearTimeout(giveUp);
        // Once is a change of headphones; at once after the start it will not work next time either.
        if (this.proc === proc && Date.now() - began < 5000) this.broken = true;
        if (this.proc === proc) this.ended(proc);
        resolve(false);
      };
      proc.on('error', over);
      proc.on('close', over);
    });
  }

  private handle(e: Exclude<Event, { event: 'ready' }>): void {
    if (e.event === 'error') return this.onDebug(`voice-io: ${e.message}`);
    if (e.event === 'speech') return void (this.recording && this.onSpeech());
    if (e.event === 'played') {
      if (this.playing?.id !== e.id) return;
      const { done } = this.playing;
      this.playing = undefined;
      return done(true);
    }
    if (this.recording?.id !== e.id) return;
    const { file, done } = this.recording;
    this.recording = undefined;
    if (!e.found) safeUnlink(file);
    done(e.found ? file : null);
  }

  private ended(proc: ChildProcess): void {
    if (this.proc !== proc) return;
    const { playing, recording } = this;
    this.proc = this.playing = this.recording = undefined;
    this.ready = false;
    playing?.done(false);
    recording?.done(null);
  }

  private send(command: object): void {
    if (this.ready) this.proc?.stdin?.write(`${JSON.stringify(command)}\n`);
  }
}
