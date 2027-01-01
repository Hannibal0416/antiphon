import type { Duplex } from 'node:stream';

/** A line that isn't one is from something else than Antiphon. */
const LINE_END = 10;

/**
 * The next line of JSON on a connection that also carries other things. What comes after it stays there for the next one who
 * reads. Fails if the connection ends, or if the line is longer than it may be.
 */
export function readMessage(socket: Duplex, longest: number, ms?: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let length = 0;
    const over = () => {
      clearTimeout(late);
      socket.off('data', hear).off('end', gone).off('close', gone);
      socket.pause();
    };
    const fail = (why: string) => (over(), reject(new Error(why)));
    const gone = () => fail('the connection was lost');
    const late = ms === undefined ? undefined : setTimeout(() => fail('it said nothing'), ms);
    const hear = (part: Buffer) => {
      const end = part.indexOf(LINE_END);
      length += end < 0 ? part.length : end;
      if (length > longest) return fail('that is too long');
      parts.push(end < 0 ? part : part.subarray(0, end));
      if (end < 0) return;
      over();
      const rest = part.subarray(end + 1);
      if (rest.length) socket.unshift(rest);
      try {
        const message: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
        if (!message || typeof message !== 'object') throw new Error('not an object');
        resolve(message);
      } catch {
        reject(new Error('that was no message'));
      }
    };
    if (socket.destroyed) return gone();
    socket.on('data', hear).on('end', gone).on('close', gone);
    socket.resume();
  });
}

export const writeMessage = (socket: Duplex, message: object): void => void socket.write(`${JSON.stringify(message)}\n`);
