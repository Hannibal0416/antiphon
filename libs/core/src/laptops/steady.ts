/** What gets lines of JSON to the other laptop, for as long as that works. */
export interface Wire {
  sendText(text: string): void;
  end(): void;
}

/** `n` = the number of the message in it, if there is one. `a` = up to where the other side's messages have arrived. */
interface Frame<M> {
  a: number;
  n?: number;
  m?: M;
}

/** So much waits for a laptop that is away. After that, it is better to begin anew than to fill the memory. */
const MOST = 32_000_000;
/** What arrived is confirmed this soon, with the next message if there is one before. */
const CONFIRMS_MS = 200;

/**
 * Messages between two laptops, over one connection after another. Each has a number, and is kept until the other side has said
 * that it arrived. So a laptop that sleeps or changes its network gets what it missed, in order, and nothing twice.
 */
export class Steady<Out, In> {
  private kept: { n: number; text: string }[] = [];
  private letters = 0;
  private sent = 0;
  private got = 0;
  private wire: Wire | undefined;
  private confirming: NodeJS.Timeout | undefined;
  isOver = false;

  constructor(
    private readonly o: {
      heard(message: In): void;
      /** Too much waits, so it is over. */
      full(): void;
      most?: number;
    },
  ) {}

  /** The last message that arrived here. */
  get last(): number {
    return this.got;
  }

  get isConnected(): boolean {
    return !!this.wire;
  }

  send(message: Out): void {
    if (this.isOver) return;
    const text = JSON.stringify(message);
    const n = ++this.sent;
    this.kept.push({ n, text });
    this.letters += text.length;
    this.put(n, text);
    if (this.letters <= (this.o.most ?? MOST)) return;
    this.end();
    this.o.full();
  }

  /** What nobody confirmed. Some of it may have arrived. */
  get unsure(): Out[] {
    return this.kept.map(({ text }) => JSON.parse(text) as Out);
  }

  /** Whether all is still here that the other side needs, if it got everything up to `theirs`. */
  canGoOn(theirs: number): boolean {
    return !this.isOver && Number.isInteger(theirs) && theirs <= this.sent && theirs >= this.sent - this.kept.length;
  }

  /** A new connection, on which the other side says how far it got. False if it can't go on from there. */
  attach(wire: Wire, theirs: number): boolean {
    if (!this.canGoOn(theirs)) return false;
    this.detach();
    this.confirmed(theirs);
    this.wire = wire;
    for (const { n, text } of this.kept) this.put(n, text);
    return true;
  }

  /** The connection is gone. Without `wire`, whichever it is. */
  detach(wire = this.wire): void {
    if (this.wire !== wire) return;
    this.wire = undefined;
    clearTimeout(this.confirming);
    this.confirming = undefined;
  }

  /** A line came over this connection. False if it makes no sense, and then the connection should end. */
  arrived(wire: Wire, frame: unknown): boolean {
    if (this.isOver || this.wire !== wire) return true;
    const { a, n, m } = frame as Partial<Frame<In>>;
    if (!Number.isInteger(a) || a! > this.sent) return false;
    this.confirmed(a!);
    if (n === undefined) return true;
    // One that was sent again though it had arrived.
    if (Number.isInteger(n) && n <= this.got) return true;
    if (n !== this.got + 1) return false;
    this.got = n;
    this.confirming ??= setTimeout(() => this.beat(), CONFIRMS_MS);
    this.confirming.unref?.();
    this.o.heard(m as In);
    return true;
  }

  /** Says that this side is there, and how far it got. */
  beat(): void {
    clearTimeout(this.confirming);
    this.confirming = undefined;
    this.wire?.sendText(JSON.stringify({ a: this.got } satisfies Frame<Out>));
  }

  end(): void {
    this.isOver = true;
    this.detach();
  }

  private put(n: number, text: string): void {
    if (!this.wire) return;
    clearTimeout(this.confirming);
    this.confirming = undefined;
    this.wire.sendText(`{"a":${this.got},"n":${n},"m":${text}}`);
  }

  private confirmed(upTo: number): void {
    while (this.kept.length && this.kept[0].n <= upTo) this.letters -= this.kept.shift()!.text.length;
  }
}
