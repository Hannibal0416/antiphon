import assert from 'node:assert/strict';
import { test } from 'node:test';
import { speakable } from '@antiphon/core/voice/clips';
import { oggOf } from '@antiphon/core/voice/ogg';

test('what is spoken has no code and no commands for the voice, and is not endless', () => {
  assert.equal(speakable('```js\nx()\n```'), '');
  const said = speakable('## The plan\n**Go** on [[slnc 9000]] now.');
  assert.match(said, /The plan/);
  assert.match(said, /Go on\s+slnc 9000\s+now\./);
  const long = speakable('This is a sentence that says something. '.repeat(100));
  assert.ok(long.length < 1600);
  assert.match(long, /something\.\nThe rest is in the text\.$/);
});

/** As afconvert writes it, with 60 packets of these sizes. */
function caf(sizes: number[]): Buffer {
  const chunk = (name: string, data: Buffer) => {
    const size = Buffer.alloc(8);
    size.writeBigInt64BE(BigInt(data.length));
    return Buffer.concat([Buffer.from(name), size, data]);
  };
  const desc = Buffer.alloc(32);
  desc.write('opus', 8);
  desc.writeUInt32BE(960, 20);
  const table = Buffer.alloc(24);
  table.writeBigInt64BE(BigInt(sizes.length));
  table.writeBigInt64BE(57_000n, 8);
  table.writeInt32BE(312, 16);
  const packed = sizes.flatMap((n) => (n > 127 ? [128 | (n >> 7), n & 127] : [n]));
  return Buffer.concat([
    Buffer.from('caff\0\x01\0\0', 'latin1'),
    chunk('desc', desc),
    chunk('free', Buffer.alloc(9)),
    chunk('pakt', Buffer.concat([table, Buffer.from(packed)])),
    chunk('data', Buffer.concat([Buffer.alloc(4), ...sizes.map((n, i) => Buffer.alloc(n, i))])),
  ]);
}

test('Opus of macOS is moved into an Ogg file, with every packet and its true length', () => {
  const sizes = Array.from({ length: 60 }, (_, i) => [0, 1, 254, 255, 256, 700][i % 6]);
  const ogg = Buffer.from(oggOf(caf(sizes)));
  const found: number[] = [];
  const pages: { kind: number; end: number; number: number }[] = [];
  for (let i = 0; i < ogg.length;) {
    assert.equal(ogg.toString('latin1', i, i + 4), 'OggS');
    const lengths = [...ogg.subarray(i + 27, i + 27 + ogg[i + 26])];
    const next = i + 27 + lengths.length + lengths.reduce((a, b) => a + b, 0);
    pages.push({ kind: ogg[i + 5], end: Number(ogg.readBigInt64LE(i + 6)), number: ogg.readUInt32LE(i + 18) });
    // The slow way, one bit after the other.
    const bare = Buffer.from(ogg.subarray(i, next));
    bare.fill(0, 22, 26);
    let sum = 0n;
    for (const byte of bare) for (let bit = 7; bit >= 0; bit--) sum = ((sum << 1n) & 0xffffffffn) ^ (((sum >> 31n) ^ BigInt((byte >> bit) & 1)) & 1n ? 0x04c11db7n : 0n);
    assert.equal(ogg.readUInt32LE(i + 22), Number(sum));
    let size = 0;
    if (pages.length > 2)
      for (const n of lengths) {
        size += n;
        if (n < 255) (found.push(size), (size = 0));
      }
    i = next;
  }
  assert.deepEqual(found, sizes);
  assert.deepEqual(pages, [
    { kind: 2, end: 0, number: 0 },
    { kind: 0, end: 0, number: 1 },
    { kind: 0, end: 48_000, number: 2 },
    { kind: 4, end: 57_312, number: 3 },
  ]);
  assert.throws(() => oggOf(Buffer.from('caff....')), /no Opus sound/);
});
