import type { ScreenComment } from '@antiphon/shared/screen/comments';
import type { Note, Picked } from '@antiphon/shared/screen/picked';

export interface Size {
  width: number;
  height: number;
}
export type Box = ScreenComment['box'];

export type Remark = Note;

// These are as for comments on the screen (native/screen-comments/Rules.swift).
/** Longest side of the picture that is sent: about 2,000 tokens. */
export const MAX_SIDE = 1600;
/** Longest side of a close-up, and how many there are at most. */
export const MAX_CROP = 800;
export const MAX_CROPS = 8;
/** What is around a thing says where it is. */
const AROUND = 24;
/** Between places that the user looked at one after the other. */
const GAP = 24;

/** The pictures below each other, all as wide as the page was. */
export function stacked(pictures: Size[]): { at: Box[]; size: Size; scale: number } {
  const width = Math.max(1, ...pictures.map((p) => p.width));
  const height = pictures.reduce((sum, p) => sum + p.height + GAP, -GAP);
  // Several may be longer together, or nothing could be read in them.
  const scale = Math.min(1, MAX_SIDE / width, (MAX_SIDE * Math.min(pictures.length, 3)) / Math.max(1, height));
  let y = 0;
  const at = pictures.map((p) => {
    const box = { x: 0, y: Math.round(y * scale), width: Math.round(p.width * scale), height: Math.round(p.height * scale) };
    y += p.height + GAP;
    return box;
  });
  return { at, size: { width: Math.round(width * scale), height: Math.max(1, Math.round(height * scale)) }, scale };
}

/** Where a part of the page is in a picture of the page. */
export function boxIn(box: Box, view: Size, at: Box): Box {
  const [kx, ky] = [at.width / view.width, at.height / view.height];
  const [x, y] = [Math.round(at.x + box.x * kx), Math.round(at.y + box.y * ky)];
  return { x, y, width: Math.max(0, Math.round(at.x + (box.x + box.width) * kx) - x), height: Math.max(0, Math.round(at.y + (box.y + box.height) * ky) - y) };
}

/** The whole picture of a page, as large as it fits, but never larger than the page was. */
export function wholeIn(view: Size, room: Size): Box {
  const k = Math.min(1, room.width / view.width, room.height / view.height);
  return { x: Math.max(0, (room.width - view.width * k) / 2), y: 0, width: view.width * k, height: view.height * k };
}

/** What a close-up shows, in the pixels of the page's picture. None if the large picture shows it as large. */
export function cropOf(box: Box, view: Size, picture: Size, scale: number): Box | undefined {
  const k = picture.width / view.width;
  const left = Math.max(0, Math.floor((box.x - AROUND) * k));
  const top = Math.max(0, Math.floor((box.y - AROUND) * k));
  const width = Math.min(picture.width, Math.ceil((box.x + box.width + AROUND) * k)) - left;
  const height = Math.min(picture.height, Math.ceil((box.y + box.height + AROUND) * k)) - top;
  if (width < 1 || height < 1) return undefined;
  return Math.min(1, MAX_CROP / Math.max(width, height)) > scale * 1.1 ? { x: left, y: top, width, height } : undefined;
}

/** Where the box for a comment goes: next to the thing, inside of `room`, and not over the thing if there is room. */
export function placeCard(card: Size, thing: Box, room: Size, gap = 8): { x: number; y: number } {
  const within = (at: number, size: number, all: number) => Math.max(gap, Math.min(at, all - size - gap));
  const x = within(thing.x, card.width, room.width);
  const y = within(thing.y, card.height, room.height);
  const [below, above] = [thing.y + thing.height + gap, thing.y - gap - card.height];
  const [right, left] = [thing.x + thing.width + gap, thing.x - gap - card.width];
  if (below + card.height + gap <= room.height) return { x, y: below };
  if (above >= gap) return { x, y: above };
  if (right + card.width + gap <= room.width) return { x: right, y };
  if (left >= gap) return { x: left, y };
  return { x, y: room.height - card.height - gap };
}

/** The same place of the same page needs only one picture. */
export function shotsOf(remarks: Remark[]): Picked[] {
  const shots = new Map<string, Picked>();
  for (const { picked } of remarks) shots.set(picked.place, picked);
  return [...shots.values()];
}
