import type { ScreenComments } from '@antiphon/shared/screen/comments';
import type { Picked, Shape } from '@antiphon/shared/screen/picked';
import { LINE, pathOf } from './drawing';
import { boxIn, cropOf, MAX_CROP, MAX_CROPS, shotsOf, stacked, type Box, type Remark, type Size } from './rules';

// What the agent gets: one picture with the numbers in it, and a close-up of each thing. It looks as from the Mac's own
// overlay (native/screen-comments/Compose.swift).

export const MARK = 'rgb(255, 69, 41)';
const EDGE = 'rgba(255, 255, 255, 0.9)';
const RADIUS = 12;
/** The number covers as little of the thing as it can. */
const OUT = RADIUS * 0.7;

const pictureOf = async (base64: string): Promise<HTMLImageElement> => {
  const image = new Image();
  image.src = `data:image/jpeg;base64,${base64}`;
  await image.decode();
  return image;
};

function canvas({ width, height }: Size): { element: HTMLCanvasElement; to: CanvasRenderingContext2D } {
  const element = document.createElement('canvas');
  element.width = Math.max(1, Math.round(width));
  element.height = Math.max(1, Math.round(height));
  const to = element.getContext('2d', { alpha: false })!;
  to.imageSmoothingQuality = 'high';
  return { element, to };
}

const jpeg = (from: HTMLCanvasElement, quality: number) => from.toDataURL('image/jpeg', quality).split(',')[1];

/** What the user drew. `at` is where the left upper corner of the page is, and `k` how large it is shown. */
function trace(to: CanvasRenderingContext2D, shapes: Shape[], at: { x: number; y: number }, k: number): void {
  to.save();
  to.translate(at.x, at.y);
  to.scale(k, k);
  to.lineCap = to.lineJoin = 'round';
  // As wide as it was for the user, but still seen when the page is shown small.
  const line = Math.max(LINE, 2 / k);
  for (const [color, width] of [
    [EDGE, line + 2 / k],
    [MARK, line],
  ] as const) {
    to.strokeStyle = color;
    to.lineWidth = width;
    for (const shape of shapes) to.stroke(new Path2D(pathOf(shape)));
  }
  to.restore();
}

function mark(to: CanvasRenderingContext2D, box: Box, number: number, all: Size, isDrawn: boolean): void {
  // A light edge, so that it is seen on red too.
  for (const [color, width] of [
    [EDGE, 4],
    [MARK, 2],
  ] as const) {
    // A drawing is seen without a box around it.
    if (isDrawn) break;
    to.strokeStyle = color;
    to.lineWidth = width;
    to.beginPath();
    to.roundRect(box.x, box.y, box.width, box.height, 3);
    to.stroke();
  }
  const [x, y] = [Math.min(Math.max(box.x - OUT, RADIUS + 1), all.width - RADIUS - 1), Math.min(Math.max(box.y - OUT, RADIUS + 1), all.height - RADIUS - 1)];
  to.beginPath();
  to.arc(x, y, RADIUS, 0, 2 * Math.PI);
  to.fillStyle = MARK;
  to.fill();
  to.strokeStyle = 'white';
  to.lineWidth = 1.5;
  to.stroke();
  to.fillStyle = 'white';
  to.font = `bold ${number > 9 ? 13 : 15}px sans-serif`;
  to.textAlign = 'center';
  to.textBaseline = 'middle';
  to.fillText(String(number), x, y + 1);
}

/** `withDetails`: also the HTML of each part, where it is in the page, and its size. */
export async function commentsOf(remarks: Remark[], withDetails = false): Promise<ScreenComments> {
  const shots = shotsOf(remarks);
  const pictures = await Promise.all(shots.map((s) => pictureOf(s.picture)));
  const { at, size, scale } = stacked(pictures);
  const { element, to } = canvas(size);
  to.fillStyle = 'rgb(128, 128, 128)';
  to.fillRect(0, 0, size.width, size.height);
  pictures.forEach((picture, i) => to.drawImage(picture, at[i].x, at[i].y, at[i].width, at[i].height));
  const crops: string[] = [];
  const comments = remarks.map(({ text, picked, shapes }, i) => {
    const n = shots.findIndex((s) => s.place === picked.place);
    const box = boxIn(picked.box, picked.view, at[n]);
    const part = crops.length < MAX_CROPS ? cropOf(picked.box, picked.view, pictures[n], scale) : undefined;
    if (part) {
      const k = Math.min(1, MAX_CROP / Math.max(part.width, part.height));
      const close = canvas({ width: part.width * k, height: part.height * k });
      close.to.drawImage(pictures[n], part.x, part.y, part.width, part.height, 0, 0, close.element.width, close.element.height);
      const all = (pictures[n].width / picked.view.width) * k;
      if (shapes) trace(close.to, shapes, { x: -part.x * k, y: -part.y * k }, all);
      crops.push(jpeg(close.element, 0.85));
    }
    if (shapes) trace(to, shapes, at[n], at[n].width / picked.view.width);
    const about = shapes
      ? { found_by: 'drawn' as const, page: picked.element.page }
      : { found_by: 'element' as const, ...(picked.text && { text: picked.text }), element: { ...picked.element, ...(withDetails && picked.details) } };
    return { id: i + 1, comment: text, ...about, box, ...(part && { crop: crops.length }) };
  });
  comments.forEach(({ box }, i) => mark(to, box, i + 1, size, !!remarks[i].shapes));
  const [first] = remarks;
  return { window: [first.picked.title, first.picked.element.page].filter(Boolean).join(', '), picture: { ...size, data: jpeg(element, 0.8) }, comments, crops };
}

/** Whether something in the page looks different now. Small things don't count, such as a blinking cursor. */
export async function isOther(one: Picked, other: Picked, box: Box): Promise<boolean> {
  const SIDE = 64;
  const grays = async (p: Picked) => {
    const picture = await pictureOf(p.picture);
    const from = boxIn(box, p.view, { x: 0, y: 0, width: picture.width, height: picture.height });
    const { to } = canvas({ width: SIDE, height: SIDE });
    to.drawImage(picture, from.x, from.y, Math.max(1, from.width), Math.max(1, from.height), 0, 0, SIDE, SIDE);
    const { data } = to.getImageData(0, 0, SIDE, SIDE);
    return Array.from({ length: SIDE * SIDE }, (_, i) => (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3);
  };
  const [a, b] = await Promise.all([grays(one), grays(other)]);
  return a.filter((n, i) => Math.abs(n - b[i]) > 24).length > (SIDE * SIDE) / 50;
}
