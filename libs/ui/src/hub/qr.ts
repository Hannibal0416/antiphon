/** Makes a QR code, as in ISO 18004: for bytes, with medium correction, which a camera still reads when 15% can't be seen. */

/** For versions 1 to 10: the bytes of correction in each block, and how many blocks with how many bytes of data there are. */
const BLOCKS: [ec: number, ...groups: [count: number, data: number][]][] = [
  [10, [1, 16]],
  [16, [1, 28]],
  [26, [1, 44]],
  [18, [2, 32]],
  [24, [2, 43]],
  [16, [4, 27]],
  [18, [4, 31]],
  [22, [2, 38], [2, 39]],
  [22, [3, 36], [2, 37]],
  [26, [4, 43], [1, 44]],
];
/** Where the middle of the small squares is, in both directions. */
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = x & 128 ? (x << 1) ^ 0x11d : x << 1;
}
const times = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** Reed and Solomon: the rest of a division by a polynomial with as many roots as there are bytes. */
function correction(data: number[], length: number): number[] {
  let divisor = [1];
  for (let i = 0; i < length; i++) divisor = [...divisor, 0].map((c, k) => c ^ times(divisor[k - 1] ?? 0, EXP[i]));
  const rest = [...data, ...Array<number>(length).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const factor = rest[i];
    for (let k = 0; k <= length; k++) rest[i + k] ^= times(divisor[k], factor);
  }
  return rest.slice(data.length);
}

/** Bits with their check bits, for the version and the format. */
function checked(value: number, divisor: number, length: number): number {
  let rest = value << length;
  for (let bit = 31; bit >= length; bit--) if ((rest >>> bit) & 1) rest ^= divisor << (bit - length);
  return (value << length) | rest;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Rows of dark and light squares, without the border. Throws if the text is too long. */
export function qr(text: string): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  const roomOf = ([, ...groups]: (typeof BLOCKS)[number]) => groups.reduce((sum, [n, data]) => sum + n * data, 0);
  const lengthBits = (version: number) => (version < 10 ? 8 : 16);
  const version = BLOCKS.findIndex((b, i) => roomOf(b) * 8 >= 4 + lengthBits(i + 1) + bytes.length * 8) + 1;
  if (!version) throw new Error('too long for a QR code');
  const [ec, ...groups] = BLOCKS[version - 1];
  const room = roomOf(BLOCKS[version - 1]);

  const bits: number[] = [];
  const add = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  add(4, 4);
  add(bytes.length, lengthBits(version));
  for (const b of bytes) add(b, 8);
  add(0, Math.min(4, room * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = Array.from({ length: bits.length / 8 }, (_, i) => Number.parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));
  for (let pad = 0xec; data.length < room; pad ^= 0xec ^ 0x11) data.push(pad);

  let at = 0;
  const blocks = groups.flatMap(([n, length]) => Array.from({ length: n }, () => data.slice(at, (at += length))));
  const checks = blocks.map((b) => correction(b, ec));
  /** The first byte of each block, then the second, and so on. */
  const woven = (all: number[][]) => Array.from({ length: Math.max(...all.map((b) => b.length)) }, (_, i) => all.flatMap((b) => (i < b.length ? [b[i]] : []))).flat();
  const stream = [...woven(blocks), ...woven(checks)];

  const size = version * 4 + 17;
  const dark: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  /** What isn't data. */
  const fixed: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const set = (x: number, y: number, on: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    dark[y][x] = on;
    fixed[y][x] = true;
  };
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ])
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const away = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, away !== 2 && away !== 4);
      }
  const align = ALIGN[version - 1];
  for (const cy of align)
    for (const cx of align) {
      // The big squares are in three corners.
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  if (version >= 7) {
    const v = checked(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const [a, b] = [size - 11 + (i % 3), Math.floor(i / 3)];
      set(a, b, ((v >>> i) & 1) === 1);
      set(b, a, ((v >>> i) & 1) === 1);
    }
  }
  const format = (mask: number) => {
    // 0 stands for medium correction.
    const f = checked(mask, 0x537, 10) ^ 0x5412;
    const bit = (i: number) => ((f >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);

  // Up and down in columns of two, from the right.
  let n = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const y = (right + 1) & 2 ? i : size - 1 - i;
      for (const x of [right, right - 1]) {
        if (fixed[y][x]) continue;
        dark[y][x] = (((stream[n >>> 3] ?? 0) >>> (7 - (n & 7))) & 1) === 1;
        n++;
      }
    }
  }

  const masked = (mask: number) => {
    format(mask);
    return dark.map((row, y) => row.map((on, x) => (fixed[y][x] ? on : on !== MASKS[mask](x, y))));
  };
  let best = masked(0);
  for (let mask = 1, least = ugliness(best); mask < 8; mask++) {
    const it = masked(mask);
    const how = ugliness(it);
    if (how < least) [best, least] = [it, how];
  }
  return best;
}

/** Long lines, blocks, and what looks like a corner make it hard to read. */
function ugliness(rows: boolean[][]): number {
  const size = rows.length;
  let sum = 0;
  for (const lines of [rows, rows[0].map((_, x) => rows.map((r) => r[x]))])
    for (const line of lines) {
      const text = line.map(Number).join('');
      for (const run of text.match(/0{5,}|1{5,}/g) ?? []) sum += run.length - 2;
      for (let i = 0; i + 11 <= size; i++) if (/^(?:10111010000|00001011101)$/.test(text.slice(i, i + 11))) sum += 40;
    }
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) if (rows[y][x] === rows[y][x + 1] && rows[y][x] === rows[y + 1][x] && rows[y][x] === rows[y + 1][x + 1]) sum += 3;
  const share = rows.flat().filter(Boolean).length / (size * size);
  return sum + Math.floor(Math.abs(share * 100 - 50) / 5) * 10;
}

/** Always dark on light, also in a dark window: many cameras can't read it the other way round. */
export function qrPicture(text: string, about: string): SVGSVGElement {
  const rows = qr(text);
  const size = rows.length + 8;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', about);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.classList.add('qr');
  const paper = document.createElementNS(NS, 'rect');
  for (const [name, value] of Object.entries({ width: size, height: size, fill: '#fff' })) paper.setAttribute(name, String(value));
  const ink = document.createElementNS(NS, 'path');
  ink.setAttribute('fill', '#000');
  ink.setAttribute('d', rows.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x + 4} ${y + 4}h1v1h-1z`] : []))).join(''));
  svg.append(paper, ink);
  return svg;
}
