// How the desktop app looks. Its main process writes it into each page that it serves, and the window tells the open ones when it changes.

export interface Style {
  style: 'choirs' | 'walk' | 'ink' | 'plain';
  /** One of COLORS. */
  colors: string;
  /** One of WALK_COLORS, for the two walks. */
  walkColors: string;
  /** No singers, and nothing that moves by itself. */
  calm: boolean;
  /** Whether the choir on Home is shown in 3D. auto: while the Mac has power from the wall. */
  scene: 'auto' | '3d' | 'still';
}

/** The pairs for "Two choirs", the first one for the night side and the second one for the day side. scripts/colorPairs.mjs makes them. */
export const COLORS: Record<string, string> = {
  paper: 'Black and paper',
  sun: 'Teal and sun',
  coral: 'Navy and coral',
  rose: 'Forest and rose',
  mint: 'Plum and mint',
  sky: 'Cocoa and sky',
  peach: 'Wine and peach',
  lime: 'Indigo and lime',
};

/** The same pairs for "Choir walk" and "Ink walk", and the violet that they have had from the start. */
export const WALK_COLORS: Record<string, string> = { violet: 'Violet', ...COLORS };

/** Attributes of a page, by the names that `dataset` has for them. Undefined = it has none. */
export function attributesOf({ style, colors, walkColors, calm, scene }: Style): Record<string, string | undefined> {
  // Two styles are drawn with one pen, and share most of their rules.
  const pen = style === 'walk' || style === 'ink' ? walkColors : undefined;
  return { style, pen, colors: style === 'choirs' ? colors : undefined, calm: calm ? '' : undefined, scene };
}
