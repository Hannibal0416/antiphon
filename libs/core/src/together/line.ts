import type { Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';

/** Whoever listens stopped reading, so this much waits for them. Then it is better to hang up than to fill the memory. */
const MOST_WAITING = 64 * 1024 * 1024;

/** One connection between two windows on this Mac, or with another laptop. Each message is a line of JSON, and they arrive in the order in which they were sent. */
export class Line<Out, In> {
  private rest = '';
  private isOver = false;
  private readonly heard: ((message: In) => void)[] = [];
  private readonly over: (() => void)[] = [];

  constructor(private readonly socket: Socket) {
    // A letter can come in two parts. Node doesn't let the socket of a web server do that itself.
    const decoder = new StringDecoder('utf8');
    socket.on('data', (part: Buffer) => this.read(decoder.write(part)));
    socket.on('error', () => socket.destroy());
    // The other side hung up. The socket of a web server stays half open then, and nobody would notice before something is sent.
    socket.on('end', () => this.end());
    socket.on('close', () => this.end());
  }

  onMessage(heard: (message: In) => void): void {
    this.heard.push(heard);
  }

  /** Called once. At once if it is over already. */
  onEnd(over: () => void): void {
    if (this.isOver) over();
    else this.over.push(over);
  }

  get isOpen(): boolean {
    return !this.isOver;
  }

  send(message: Out): void {
    this.sendText(JSON.stringify(message));
  }

  /** The same for one that is JSON already. */
  sendText(message: string): void {
    if (this.isOver) return;
    this.socket.write(`${message}\n`);
    if (this.socket.writableLength > MOST_WAITING) this.end();
  }

  /** At once, for one whose other side is gone or can't be trusted. */
  drop(): void {
    this.end();
    this.socket.destroy();
  }

  /** What was sent before still arrives. */
  end(): void {
    if (this.isOver) return;
    this.isOver = true;
    this.socket.end();
    for (const over of this.over) over();
  }

  private read(text: string): void {
    // A picture comes in many parts.
    if (!text.includes('\n')) {
      this.rest += text;
      return this.rest.length > MOST_WAITING ? this.drop() : undefined;
    }
    const lines = (this.rest + text).split('\n');
    this.rest = lines.pop()!;
    for (const line of lines) {
      if (this.isOver) return;
      let message: In;
      try {
        message = JSON.parse(line) as In;
        if (!message || typeof message !== 'object') throw new Error('not a message');
      } catch {
        return this.end();
      }
      // The other side can be another version. What can't be understood ends the connection, and never this program.
      try {
        for (const heard of this.heard) heard(message);
      } catch {
        return this.end();
      }
    }
  }
}
