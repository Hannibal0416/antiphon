import { BoxGeometry, type BufferGeometry, CircleGeometry, ConeGeometry, CylinderGeometry, ExtrudeGeometry, LatheGeometry, Shape, ShapeGeometry, SphereGeometry, Vector2 } from 'three';

// The same houses as in the drawing (libs/ui/src/road/houses.ts), from simple solids. The foot of each is at 0 0 0.

type Three = [x: number, y: number, z: number];
/** How a side is drawn: 0 paper, 1 hatched where there is shade, 2 ink with some light on it, 3 ink, 4 hatched line by line while somebody works. Some have two, side by side. */
export type Ink = number | ((triangle: number) => number);
/** `outline` = how wide the line around it is, 0 = none. `edges` = from which angle on an edge gets a line, 0 = none. */
export type Add = (geometry: BufferGeometry, at: Three, turn?: Three, ink?: Ink, outline?: number, edges?: number) => void;

const PAPER = 0;
const INK = 3;
export const cube = (w: number, h: number, d: number) => new BoxGeometry(w, h, d);
export const tube = (top: number, foot: number, h: number, parts = 14, open = false) => new CylinderGeometry(top, foot, h, parts, 1, open);
export const cone = (r: number, h: number, parts = 14) => new ConeGeometry(r, h, parts);
export const ball = (r: number, across = 14, up = 9, half = false) => new SphereGeometry(r, across, up, 0, Math.PI * 2, 0, half ? Math.PI / 2 : Math.PI);
const thin = (add: Add, g: BufferGeometry, at: Three, turn?: Three) => add(g, at, turn, INK, 0, 0);

function roof(add: Add, w: number, h: number, d: number, y: number, ink: Ink, x = 0): void {
  const s = new Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(w / 2, 0);
  s.lineTo(0, h);
  add(new ExtrudeGeometry(s, { depth: d, bevelEnabled: false }), [x, y, -d / 2], undefined, ink);
}

/** For each house: how high something can stand on it, and where a voice comes out of it. */
const POINTS: [top: number, voice: [x: number, y: number]][] = [
  [2.65, [0.4, 2.2]],
  [3.75, [0.25, 3.15]],
  [2.8, [0.2, 1.1]],
  [3.95, [-0.5, 2.2]],
  [2.95, [0.3, 2.4]],
  [2.5, [0.25, 1.4]],
  [1.7, [0.9, 2.4]],
  [3.3, [0.5, 2.4]],
];

/** `mass` = the ink of the walls. */
const HOUSES: ((add: Add, mass: number) => void)[] = [
  function piano(add, mass) {
    add(cube(1.95, 0.85, 1.15), [0, 0.42, 0], undefined, mass);
    add(cube(2.25, 0.13, 1.45), [0, 0.88, 0.05]);
    add(cube(1.7, 0.75, 0.3), [0, 1.3, -0.4], undefined, INK, 0);
    for (const x of [-0.88, 0.88]) add(cube(0.14, 0.8, 0.14), [x, 1.3, 0.5], undefined, mass);
    add(ball(0.17), [-0.35, 1.12, 0.25]);
    add(cube(0.2, 0.42, 0.2), [0.2, 1.15, 0.3]);
    add(cube(0.24, 0.26, 0.2), [0.5, 1.07, 0.3]);
    for (let k = 0; k < 7; k++) add(cube(0.34, 0.06, 0.95), [-1.02 + k * 0.34, 1.82, 0.62], [0.62, 0, 0], k % 2 ? PAPER : mass);
    add(cone(1.55, 0.6, 4), [0, 2.33, -0.05], [0, Math.PI / 4, 0], mass);
    add(cube(0.95, 0.36, 0.1), [0, 2.62, 0.35]);
    thin(add, cube(0.6, 0.05, 0.02), [0, 2.67, 0.41]);
    thin(add, cube(0.4, 0.05, 0.02), [-0.1, 2.57, 0.41]);
  },
  function lighthouse(add, mass) {
    const r = (y: number) => 0.62 - y * 0.115;
    for (let k = 0; k < 4; k++) add(tube(r((k + 1) * 0.68), r(k * 0.68), 0.68, 18), [0, 0.34 + k * 0.68, 0], undefined, k % 2 ? PAPER : mass);
    add(tube(0.52, 0.4, 0.16, 18), [0, 2.8, 0]);
    add(tube(0.26, 0.26, 0.5, 12), [0, 3.12, 0]);
    add(ball(0.17, 10, 7), [0, 3.12, 0.16], undefined, INK, 0);
    add(ball(0.33, 14, 6, true), [0, 3.36, 0], undefined, mass);
    thin(add, tube(0.02, 0.02, 0.3, 5), [0, 3.8, 0]);
    add(cube(0.85, 0.65, 0.8), [0.95, 0.32, 0.1], undefined, mass);
    roof(add, 1.05, 0.45, 0.95, 0.65, mass, 0.95);
    add(cube(0.26, 0.42, 0.04), [0.95, 0.21, 0.52], undefined, INK, 0);
    add(cube(0.24, 0.5, 0.1), [0, 0.25, 0.6], undefined, INK, 0);
    add(cube(0.14, 0.22, 0.1), [0, 1.65, 0.42], undefined, INK, 0);
  },
  function bandstand(add, mass) {
    add(tube(1.3, 1.42, 0.32, 10), [0, 0.16, 0], undefined, mass);
    add(cube(0.7, 0.16, 0.5), [0, 0.08, 1.4]);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + 0.39;
      thin(add, tube(0.05, 0.05, 1.35, 6), [Math.cos(a) * 1.1, 1, Math.sin(a) * 1.1]);
    }
    add(cone(1.62, 1.05, 12), [0, 2.18, 0], undefined, (t) => ((t < 12 ? t : t - 12) % 2 ? PAPER : mass), undefined, 6);
    add(tube(1.62, 1.5, 0.13, 12, true), [0, 1.62, 0]);
    add(ball(0.12), [0, 2.76, 0], undefined, INK);
    thin(add, tube(0.03, 0.03, 0.7, 5), [0, 0.65, 0.3]);
    add(cube(0.5, 0.34, 0.05), [0, 1.02, 0.32], [-0.3, 0.1, 0.1]);
  },
  function tree(add, mass) {
    add(tube(0.2, 0.4, 1.7, 9), [0, 0.85, 0], undefined, mass, undefined, 0);
    for (const [x, y, z, r] of [[-0.05, 2.75, -0.25, 1], [0.75, 2.35, -0.3, 0.66], [-0.8, 2.3, -0.25, 0.62], [0.35, 3.3, -0.3, 0.62], [-0.45, 3.2, -0.35, 0.55]]) add(ball(r, 16, 11), [x, y, z], undefined, mass, undefined, 0); // prettier-ignore
    add(cube(1.7, 0.12, 1.2), [0, 1.62, 0.5]);
    add(cube(0.95, 0.65, 0.7), [0, 2, 0.5]);
    roof(add, 1.25, 0.45, 0.95, 2.32, INK);
    add(cube(0.22, 0.45, 0.04), [0.2, 1.9, 0.87], undefined, INK, 0);
    add(cube(0.24, 0.24, 0.04), [-0.2, 2.02, 0.87], undefined, INK, 0);
    for (const x of [0.5, 0.78]) add(cube(0.05, 1.75, 0.05), [x, 0.8, 1.2], [-0.13, 0, 0], PAPER, 0);
    for (let k = 0; k < 6; k++) thin(add, cube(0.3, 0.04, 0.05), [0.64, 0.2 + k * 0.25, 1.28 - k * 0.032]);
  },
  function clock(add, mass) {
    add(cube(1.25, 0.16, 1.25), [0, 0.08, 0]);
    add(cube(1.05, 2.35, 1.05), [0, 1.3, 0], undefined, mass);
    for (const [x, z, a] of [[0, 0.53, 0], [0.53, 0, Math.PI / 2], [-0.53, 0, Math.PI / 2]]) add(cube(0.78, 1.75, 0.03), [x, 1.15, z], [0, a, 0], PAPER, 0); // prettier-ignore
    for (const y of [0.75, 1.15, 1.55]) thin(add, cube(0.78, 0.045, 0.02), [0, y, 0.56]);
    thin(add, cube(0.045, 1.75, 0.02), [0.12, 1.15, 0.56]);
    add(cube(0.3, 0.36, 0.04), [-0.16, 1.35, 0.56], undefined, INK, 0);
    add(cube(0.75, 0.18, 0.04), [0, 2.24, 0.54]);
    add(cube(1.2, 0.14, 1.2), [0, 2.52, 0]);
    add(tube(0.3, 0.74, 0.28, 4), [0, 2.73, 0], [0, Math.PI / 4, 0], mass);
    add(ball(0.09), [0, 2.95, 0], undefined, INK);
  },
  function tent(add, mass) {
    add(cone(1.5, 2.3, 12), [0, 1.15, 0], undefined, (t) => ((t < 12 ? t : t - 12) % 2 ? PAPER : mass), undefined, 6);
    const door = new Shape();
    door.moveTo(-0.36, 0);
    door.lineTo(0.36, 0);
    door.lineTo(0, 1.35);
    thin(add, new ShapeGeometry(door), [0, 0.02, 1.52], [-0.57, 0, 0]);
    thin(add, tube(0.03, 0.03, 0.4, 5), [0, 2.4, 0]);
    for (const x of [-1, 1]) thin(add, cube(0.02, 2.5, 0.02), [x * 1.05, 1.02, 0.6], [0, 0, x * 0.75]);
  },
  function horn(add, mass) {
    add(cube(1.7, 1.05, 1.2), [0, 0.52, 0], undefined, mass);
    roof(add, 2.05, 0.6, 1.4, 1.05, mass);
    add(cube(0.36, 0.66, 0.04), [0, 0.33, 0.61], undefined, INK, 0);
    for (const x of [-0.52, 0.52]) add(cube(0.32, 0.32, 0.04), [x, 0.62, 0.61]);
    const bell = [[0.07, 0], [0.09, 0.3], [0.14, 0.6], [0.26, 0.85], [0.5, 1.05], [0.74, 1.13]].map(([x, y]) => new Vector2(x, y)); // prettier-ignore
    add(new LatheGeometry(bell, 18), [0.05, 1.5, 0.1], [0.5, 0, -0.75], mass, undefined, 0);
    thin(add, new CircleGeometry(0.72, 18), [0.86, 2.36, 0.62], [-0.72, 0.75, 0]);
  },
  function tower(add, mass) {
    for (const [x, z] of [[-0.55, -0.5], [0.55, -0.5], [-0.55, 0.5], [0.55, 0.5]]) thin(add, tube(0.05, 0.05, 1.65, 6), [x, 0.8, z], [z * 0.2, 0, -x * 0.2]); // prettier-ignore
    for (const y of [0.55, 1.1]) thin(add, cube(1.25, 0.06, 0.06), [0, y, 0.55]);
    for (const a of [0.41, -0.41]) thin(add, cube(1.35, 0.045, 0.045), [0, 0.82, 0.56], [0, 0, a]);
    add(tube(0.98, 0.98, 0.1, 18), [0, 1.62, 0]);
    add(tube(0.84, 0.84, 1.05, 18), [0, 2.2, 0], undefined, mass);
    add(cube(0.9, 0.45, 0.06), [0, 2.25, 0.86]);
    thin(add, cube(0.55, 0.05, 0.02), [0, 2.32, 0.9]);
    thin(add, cube(0.4, 0.05, 0.02), [-0.07, 2.2, 0.9]);
    add(cone(1.02, 0.6, 18), [0, 3.02, 0], undefined, mass);
  },
];

export function buildHouse(i: number, add: Add, mass: number): { top: number; voice: [x: number, y: number] } {
  HOUSES[i % HOUSES.length](add, mass);
  const [top, voice] = POINTS[i % POINTS.length];
  return { top, voice };
}
