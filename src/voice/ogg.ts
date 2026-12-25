/**
 * Messengers want voice messages as Opus in an Ogg file. macOS can make Opus, but only puts it in a file of its own (CAF),
 * so the packets are moved from one to the other. Nothing has to be installed for that.
 */
const PER_PAGE = 50;

export function oggOf(caf: Buffer): Uint8Array {
  const { samples, before, length, packets } = readCaf(caf);
  const head = Buffer.alloc(19);
  head.write('OpusHead');
  head.writeUInt8(1, 8);
  head.writeUInt8(1, 9); // one channel
  head.writeUInt16LE(before, 10);
  head.writeUInt32LE(48_000, 12);
  const tags = Buffer.concat([Buffer.from('OpusTags'), sized('antiphon'), Buffer.alloc(4)]);
  const pages = [page([head], 0, 0, 2), page([tags], 0, 1, 0)];
  for (let i = 0; i < packets.length; i += PER_PAGE) {
    const some = packets.slice(i, i + PER_PAGE);
    const isLast = i + PER_PAGE >= packets.length;
    // The last packet is filled up with silence, which is cut off again by the time it ends.
    pages.push(page(some, isLast ? before + length : (i + some.length) * samples, pages.length, isLast ? 4 : 0));
  }
  return new Uint8Array(Buffer.concat(pages));
}

function readCaf(caf: Buffer): { samples: number; before: number; length: number; packets: Buffer[] } {
  const chunks = new Map<string, Buffer>();
  for (let i = 8; i + 12 <= caf.length; ) {
    const size = Number(caf.readBigInt64BE(i + 4));
    const end = size < 0 ? caf.length : i + 12 + size; // the last one may leave out its size
    chunks.set(caf.toString('latin1', i, i + 4), caf.subarray(i + 12, end));
    i = end;
  }
  const [desc, table, data] = ['desc', 'pakt', 'data'].map((name) => chunks.get(name));
  if (!desc || !table || !data || desc.toString('latin1', 8, 12) !== 'opus') throw new Error('this Mac made no Opus sound');
  const packets: Buffer[] = [];
  let [at, from] = [24, 4];
  for (let n = Number(table.readBigInt64BE(0)); n > 0; n--) {
    let size = 0;
    let byte: number;
    do {
      byte = table.readUInt8(at++);
      size = size * 128 + (byte & 127);
    } while (byte & 128);
    packets.push(data.subarray(from, from + size));
    from += size;
  }
  return { samples: desc.readUInt32BE(20), before: table.readInt32BE(16), length: Number(table.readBigInt64BE(8)), packets };
}

/** `end`: how many samples there are up to here. `kind`: 2 for the first page and 4 for the last. */
function page(packets: Buffer[], end: number, number: number, kind: number): Buffer {
  const sizes = packets.flatMap((p) => [...Array<number>(Math.floor(p.length / 255)).fill(255), p.length % 255]);
  const head = Buffer.alloc(27);
  head.write('OggS');
  head.writeUInt8(kind, 5);
  head.writeBigInt64LE(BigInt(end), 6);
  head.writeUInt32LE(1, 14);
  head.writeUInt32LE(number, 18);
  head.writeUInt8(sizes.length, 26);
  const all = Buffer.concat([head, Buffer.from(sizes), ...packets]);
  all.writeUInt32LE(checksum(all), 22);
  return all;
}

const TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i << 24;
  for (let bit = 0; bit < 8; bit++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
  return c;
});

/** Not the usual one of zip files, so there is none to use. */
function checksum(bytes: Buffer): number {
  let c = 0;
  for (const b of bytes) c = (c << 8) ^ TABLE[(c >>> 24) ^ b];
  return c >>> 0;
}

function sized(text: string): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(text.length);
  return Buffer.concat([size, Buffer.from(text)]);
}
