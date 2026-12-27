import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from 'three';
import { cast, type Doing, type Role } from '../../../choirs/cast';
import { type OnStage, SAYS } from '../../../choirs/home';
import type { Play } from './stage';

// Two choirs in 3D: the same stairs, singers and seam as in the drawing, from simple solids in flat colors with one hard step of shade.
// The measures are those of the drawing, 100 to 1.

/** Where the neck of each robe is. */
const NECK = { cone: 0.66, dome: 0.52, tall: 0.84, wide: 0.6 };
const HEAD = 0.2;
/** Those that have a sleeve of another color than the robe. */
const SLEEVES: Record<string, string> = { pink: 'pink2', lilac: 'lilac2', mint: 'mint2', sky: 'sky2', white: 'cream2', coral: 'coral2' };
/** The color of what a singer does. */
const TONE = { you: 'acc', live: 'live', done: 'cream' };
/** How many rings each voice has. */
const RINGS = 6;
/** The left edge of the words, and how far the ground goes. */
const LEFT = -3.92;
const FAR = 16;
const TURN = Math.PI * 2;

const at = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => new Matrix4().compose(new Vector3(x, y, z), new Quaternion(), new Vector3(sx, sy, sz));
const turned = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => new Matrix4().makeRotationFromEuler(new Euler(rx, ry, rz)).setPosition(x, y, z);
const v = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
/** The seam leans, as in the drawing. */
const seamX = (y: number) => -0.165 * y;

/** One material for everything. Colors go out as they are written, lit or in shade, with nothing in between. */
const flat = () =>
  new ShaderMaterial({
    side: DoubleSide,
    vertexShader: `attribute vec3 tint; varying vec3 vT; varying vec3 vN;
      void main() {
        vT = tint; vec4 p = vec4(position, 1.); vec3 n = normal;
        #ifdef USE_INSTANCING
          p = instanceMatrix * p; n = vec3(0.);
        #endif
        vN = mat3(modelMatrix) * n; gl_Position = projectionMatrix * modelViewMatrix * p;
      }`,
    fragmentShader: `varying vec3 vT; varying vec3 vN;
      void main() {
        float l = length(vN); vec3 c = vT;
        if (l > .3 && dot(vN / l, normalize(vec3(.62, .62, .55))) < .06) c = vT * vec3(.74, .74, .86);
        gl_FragColor = vec4(c, 1.);
      }`,
  });

type Rgb = [number, number, number];
/** The colors that the page has now, by the names of the drawing. */
export interface Colors {
  css(name: string): string;
  rgb(name: string): Rgb;
}
export function colorsOf(el: Element): Colors {
  const all = getComputedStyle(el);
  const css = (name: string) => all.getPropertyValue(`--c-${name}`).trim() || '#888888';
  const found = new Map<string, Rgb>();
  return {
    css,
    rgb(name) {
      let c = found.get(name);
      if (!c) {
        // As it is written, and not in the space that three.js counts in.
        const { r, g, b } = new Color().setStyle(css(name), SRGBColorSpace).convertLinearToSRGB();
        found.set(name, (c = [r, g, b]));
      }
      return c;
    },
  };
}

/** Collects solids and makes one mesh of them. */
class Kit {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly tint: number[] = [];

  /** `round`: how smooth its balls are. */
  constructor(
    private readonly colors: Colors,
    private readonly material: ShaderMaterial,
    private readonly round: number,
  ) {}

  add(geometry: BufferGeometry, color: string, m?: Matrix4, isLit = true): this {
    if (m) geometry.applyMatrix4(m);
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    const a = g.attributes.position.array;
    const b = g.attributes.normal.array;
    const c = this.colors.rgb(color);
    for (let i = 0; i < a.length; i += 3) {
      this.pos.push(a[i], a[i + 1], a[i + 2]);
      if (isLit) this.nor.push(b[i], b[i + 1], b[i + 2]);
      else this.nor.push(0, 0, 0);
      this.tint.push(...c);
    }
    return this;
  }
  ball(x: number, y: number, z: number, r: number, color: string, sx = 1, sy = 1, sz = 1, parts = 16): this {
    return this.add(new SphereGeometry(r, Math.max(6, Math.round(parts * this.round)), Math.max(4, Math.ceil(parts * this.round * 0.6))), color, at(x, y, z, sx, sy, sz));
  }
  box(x: number, y: number, z: number, w: number, h: number, d: number, color: string): this {
    return this.add(new BoxGeometry(w, h, d), color, at(x, y, z));
  }
  drum(y: number, below: number, above: number, h: number, color: string, deep = 1): this {
    return this.add(new CylinderGeometry(above, below, h, 24), color, at(0, y + h / 2, 0, 1, 1, deep));
  }
  /** A rod with round ends. */
  limb(a: Vector3, b: Vector3, r: number, color: string, parts = 10): this {
    const d = b.clone().sub(a);
    const long = d.length();
    const m = new Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), new Quaternion().setFromUnitVectors(v(0, 1), d.normalize()), v(1, 1, 1));
    this.add(new CylinderGeometry(r, r, long, parts, 1, true), color, m);
    return this.ball(a.x, a.y, a.z, r, color, 1, 1, 1, parts).ball(b.x, b.y, b.z, r, color, 1, 1, 1, parts);
  }
  plane(points: Rgb[], color: string): this {
    const g = new BufferGeometry();
    const all: number[] = [];
    for (let i = 1; i < points.length - 1; i++) all.push(...points[0], ...points[i], ...points[i + 1]);
    g.setAttribute('position', new Float32BufferAttribute(all, 3));
    g.setAttribute('normal', new Float32BufferAttribute(new Array(all.length).fill(0), 3));
    return this.add(g, color, undefined, false);
  }
  mesh(): Mesh {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.nor, 3));
    g.setAttribute('tint', new Float32BufferAttribute(this.tint, 3));
    return new Mesh(g, this.material);
  }
}

// ------------------------------------------------------------- the singers

/** A head. The middle of it is 0 0 0. */
function headOf(k: Kit, [, , , skin, hair, color]: Role, state: Doing): Mesh {
  const cap = (deep: number, back = -0.32, big = 0.247) => k.add(new SphereGeometry(big, 24, 12, 0, TURN, 0, deep), color, turned(0, 0, 0, back));
  k.ball(0, 0, 0, 0.23, skin, 1, 1, 1, 26);
  switch (hair) {
    case 'bob':
      cap(1.3);
      k.add(new CylinderGeometry(0.262, 0.275, 0.3, 24, 1, true, 0.95, 4.38), color, at(0, -0.1, -0.01)).ball(0, 0.02, -0.06, 0.255, color);
      break;
    case 'puffs':
      cap(1.15);
      k.ball(-0.2, 0.19, -0.02, 0.13, color).ball(0.2, 0.19, -0.02, 0.13, color);
      break;
    case 'bun':
      cap(1.15);
      k.ball(0, 0.31, -0.02, 0.11, color);
      break;
    case 'bowl':
      cap(1.42, -0.2, 0.255);
      break;
    case 'beard':
      k.add(new SphereGeometry(0.25, 24, 12, 0, TURN, 1.62, 1.53), color, turned(0, 0, 0, -0.12));
      k.ball(-0.235, 0.03, 0, 0.06, color).ball(0.235, 0.03, 0, 0.06, color);
      break;
    case 'cap':
      cap(1.3, 0, 0.25);
      k.add(new CylinderGeometry(0.3, 0.3, 0.05, 24), color, at(0, 0.075, 0.03)).ball(0, 0.28, 0, 0.05, 'coral');
      break;
    case 'cone':
      k.add(new ConeGeometry(0.24, 0.42, 24), color, turned(0, 0.27, -0.03, -0.12)).ball(0, 0.48, -0.05, 0.06, 'pink');
      break;
    case 'crest':
      cap(1.05);
      for (const [x, h] of [
        [-0.13, 0.25],
        [0, 0.32],
        [0.13, 0.25],
      ])
        k.add(new ConeGeometry(0.085, h, 10), color, turned(x, 0.2 + h / 3, -0.02, 0, 0, -x * 1.4));
  }
  const out = hair === 'beard' ? 0.012 : 0;
  /** How far out the face is here. */
  const z = (x: number, y: number) => Math.sqrt(Math.max(0.01, 0.245 * 0.245 - x * x - y * y));
  /** A bent line on the face: a closed eye or a mouth. */
  const bow = (x: number, y: number, w: number, up: number) => {
    let a: Vector3 | undefined;
    for (let i = 0; i <= 5; i++) {
      const angle = (i / 5) * Math.PI;
      const [px, py] = [x - Math.cos(angle) * w, y + Math.sin(angle) * w * up];
      const b = v(px, py, z(px, py) + out);
      if (a) k.limb(a, b, 0.015, 'ink', 6);
      a = b;
    }
  };
  if (state === 'live') {
    bow(-0.085, 0.015, 0.042, 1.1);
    bow(0.085, 0.015, 0.042, 1.1);
    k.ball(0, -0.1, z(0, -0.1) - 0.012 + out, 0.075, 'ink', 1, 1.15, 0.5).ball(0, -0.135, z(0, -0.13) + 0.016 + out, 0.045, 'pink', 1, 0.7, 0.5);
  } else if (state === 'you') {
    for (const x of [-0.088, 0.088]) k.ball(x, 0.02, z(x, 0.02) - 0.02, 0.062, 'eye', 1, 1, 0.5).ball(x, 0.02, z(x, 0.02) + 0.012, 0.033, 'ink', 1, 1, 0.4);
    bow(0, -0.1, 0.042, -0.12);
  } else if (state === 'done') {
    bow(-0.085, 0.02, 0.042, -0.9);
    bow(0.085, 0.02, 0.042, -0.9);
    bow(0, -0.075, 0.06, -0.8);
  } else {
    for (const x of [-0.085, 0.085]) k.ball(x, 0.015, z(x, 0), 0.027, 'ink', 1, 1, 0.5);
    bow(0, -0.08, 0.05, -0.7);
  }
  return k.mesh();
}

function bodyOf(k: Kit, [robe, color, trim, skin]: Role, state: Doing): Mesh {
  const neck = NECK[robe];
  const sleeve = SLEEVES[color] ?? color;
  if (state === 'done') {
    // Sits on the edge, with a flag.
    k.add(new SphereGeometry(1, 26, 10, 0, TURN, 0, Math.PI / 2), color, at(0, 0, 0, 0.44, 0.42, 0.36));
    k.add(new SphereGeometry(1, 26, 5, 0, TURN, 1.32, 0.2508), trim, at(0, 0, 0, 0.45, 0.43, 0.37));
    k.limb(v(-0.15, 0.07, 0.3), v(-0.16, 0.05, 0.5), 0.07, 'ink2').limb(v(0.15, 0.07, 0.3), v(0.16, 0.05, 0.5), 0.07, 'ink2');
    k.limb(v(0.5, 0, 0.1), v(0.5, 0.8, 0.1), 0.02, 'white').box(0.67, 0.67, 0.1, 0.32, 0.25, 0.025, 'white');
    k.limb(v(0.59, 0.67, 0.125), v(0.64, 0.615, 0.125), 0.02, 'ink').limb(v(0.64, 0.615, 0.125), v(0.74, 0.73, 0.125), 0.02, 'ink');
    return k.mesh();
  }
  k.ball(-0.1, 0.035, 0.14, 0.08, 'ink2', 1, 0.55, 1.3).ball(0.1, 0.035, 0.14, 0.08, 'ink2', 1, 0.55, 1.3);
  /** How wide the shoulders are, and how far out the front is. */
  let wide = 0.27;
  let front = 0.28;
  switch (robe) {
    case 'cone': {
      const r = (y: number) => 0.388 - (y - 0.05) * 0.43;
      k.drum(0.05, 0.38, 0.1, 0.66, color).drum(0.06, r(0.06), r(0.13), 0.07, trim).drum(0.19, r(0.19), r(0.23), 0.04, trim);
      wide = 0.15;
      front = 0.16;
      break;
    }
    case 'dome':
      k.add(new SphereGeometry(0.42, 26, 12, 0, TURN, 0, Math.PI / 2), color, at(0, 0.2, 0, 1, 1, 0.85)).drum(0.04, 0.42, 0.42, 0.16, trim, 0.85);
      wide = 0.3;
      front = 0.3;
      break;
    case 'tall':
      k.drum(0.05, 0.27, 0.27, 0.58, color).ball(0, 0.63, 0, 0.27, color);
      for (const y of [0.12, 0.26, 0.4]) k.drum(y, 0.276, 0.276, 0.055, trim);
      wide = 0.24;
      break;
    case 'wide':
      k.drum(0.05, 0.38, 0.37, 0.42, color, 0.75).ball(0, 0.47, 0, 0.37, color, 1, 0.5, 0.75).box(0, 0.3, 0.285, 0.13, 0.5, 0.02, trim);
      wide = 0.32;
  }
  const shoulder = neck - 0.12;
  const hand = (x: number, y: number, z: number) => k.ball(x, y, z, 0.065, skin, 1, 1, 1, 12);
  const arm = (from: Vector3, to: Vector3) => k.limb(from, to, 0.055, sleeve);
  if (state === 'live') {
    // Holds a book.
    const y = neck - 0.32;
    const z = front + 0.16;
    for (const d of [-1, 1]) {
      arm(v(d * wide, shoulder, 0.02), v(d * 0.24, y, z));
      hand(d * 0.25, y - 0.02, z + 0.02);
      k.add(new BoxGeometry(0.24, 0.2, 0.018), 'eye', turned(d * 0.115, y + 0.04, z + 0.02, -0.5, -d * 0.32));
      k.add(new BoxGeometry(0.255, 0.215, 0.014), 'ink', turned(d * 0.118, y + 0.028, z + 0.004, -0.5, -d * 0.32));
    }
    k.limb(v(0, y - 0.06, z + 0.115), v(0, y + 0.13, z + 0.015), 0.012, 'ink', 6);
  } else if (state === 'you') {
    // The sign with the question is up.
    const y = neck + 0.47;
    arm(v(wide, shoulder, 0.02), v(0.47, neck + 0.08, 0.1));
    hand(0.48, neck + 0.12, 0.1);
    k.limb(v(0.49, neck + 0.1, 0.1), v(0.49, neck + 0.3, 0.1), 0.02, 'white');
    k.add(new CylinderGeometry(0.185, 0.185, 0.035, 28), 'acc', turned(0.49, y, 0.1, Math.PI / 2));
    k.add(new TorusGeometry(0.055, 0.02, 7, 14, 4.1), 'ink', turned(0.49, y + 0.045, 0.125, 0, 0, -1.2));
    k.limb(v(0.49, y - 0.012, 0.125), v(0.49, y - 0.04, 0.125), 0.02, 'ink').ball(0.49, y - 0.1, 0.125, 0.026, 'ink');
    arm(v(-wide, shoulder, 0.02), v(-wide - 0.1, shoulder - 0.24, 0.08));
    hand(-wide - 0.11, shoulder - 0.28, 0.09);
  } else {
    for (const d of [-1, 1]) arm(v(d * wide, shoulder, 0.02), v(d * 0.06, shoulder - 0.2, front + 0.08));
    hand(0, shoulder - 0.21, front + 0.1);
  }
  return k.mesh();
}

/** The user, with the baton. */
function yourself(body: Kit, head: Kit): Group {
  body.ball(-0.09, 0.03, 0.12, 0.075, 'white', 1, 0.55, 1.3).ball(0.09, 0.03, 0.12, 0.075, 'white', 1, 0.55, 1.3).drum(0.05, 0.31, 0.11, 0.58, 'coat');
  body
    .add(new ConeGeometry(0.1, 0.2, 3), 'white', turned(0, 0.52, 0.13, -0.35, 0, Math.PI))
    .ball(0, 0.34, 0.235, 0.025, 'acc')
    .ball(0, 0.22, 0.285, 0.025, 'acc');
  body
    .limb(v(-0.15, 0.5, 0.05), v(-0.38, 0.68, 0.14), 0.052, 'coat')
    .ball(-0.4, 0.7, 0.15, 0.062, 'cream')
    .limb(v(-0.37, 0.66, 0.15), v(-0.54, 1, 0.17), 0.018, 'white');
  body.limb(v(0.15, 0.5, 0.05), v(0.33, 0.33, 0.12), 0.052, 'coat').ball(0.35, 0.31, 0.13, 0.062, 'cream');
  head.ball(0, 0, 0, 0.22, 'cream', 1, 1, 1, 26).add(new SphereGeometry(0.236, 24, 12, 0, TURN, 0, 1.25), 'ink', turned(0, 0, 0, -0.3));
  head.ball(0.05, 0.16, -0.24, 0.1, 'ink', 0.8, 0.6, 1.5).ball(-0.08, 0.01, 0.212, 0.027, 'ink', 1, 1, 0.5).ball(0.08, 0.01, 0.212, 0.027, 'ink', 1, 1, 0.5);
  const smile = (part: number) => {
    const [x, y] = [-Math.cos(part * Math.PI) * 0.05, -0.075 - Math.sin(part * Math.PI) * 0.035];
    return v(x, y, Math.sqrt(0.055 - x * x - y * y));
  };
  for (let i = 0; i < 6; i++) head.limb(smile(i / 6), smile((i + 1) / 6), 0.013, 'ink', 6);
  const top = head.mesh();
  top.position.y = 0.8;
  top.rotation.y = -0.5;
  const all = new Group();
  all.add(body.mesh(), top);
  all.position.set(0.98, 0.45, 0.35);
  all.scale.setScalar(1.12);
  return all;
}

// --------------------------------------------------------------- the words

/** Pixels of the canvas for one unit. */
const SHARP = 190;

/** A picture of words. `draw` counts 100 to one unit. */
function plate(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): Mesh | undefined {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * SHARP);
  canvas.height = Math.round(h * SHARP);
  const g = canvas.getContext('2d');
  if (!g) return undefined;
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  const paint = () => {
    g.setTransform(SHARP / 100, 0, 0, SHARP / 100, 0, 0);
    g.clearRect(0, 0, w * 100, h * 100);
    draw(g);
    map.needsUpdate = true;
  };
  paint();
  // The font can still be on its way.
  if (document.fonts.status !== 'loaded') void document.fonts.ready.then(paint);
  return new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map, transparent: true, depthWrite: false }));
}

/** The words on so many lines of a width. The last one says if there was more. */
function fold(g: CanvasRenderingContext2D, text: string, width: number, most: number): string[] {
  const all = [''];
  for (const word of text.split(/\s+/)) {
    const last = all.length - 1;
    const longer = all[last] ? `${all[last]} ${word}` : word;
    if (!all[last] || g.measureText(longer).width <= width) all[last] = longer;
    else all.push(word);
  }
  const isCut = all.length > most;
  const kept = all.slice(0, most);
  return kept.map((line, i) => {
    const more = isCut && i === most - 1 ? '…' : '';
    if (g.measureText(line + more).width <= width) return line + more;
    let short = line;
    while (short && g.measureText(`${short}…`).width > width) short = short.slice(0, -1);
    return `${short}…`;
  });
}

const SIGNS = {
  you: 'M3 6.5V4.6M5.7 6.5V2M8.4 6.5V1.8M11.1 6.5V3.4',
  live: 'M1.4 7a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0 -5.2 0M8.4 3.6a5 5 0 0 1 0 6.8M11 1.4a8 8 0 0 1 0 11.2',
  done: 'M2 7.6l3.6 3.7L12 3.2',
};
function sign(g: CanvasRenderingContext2D, state: Doing, x: number, y: number, size: number, colors: Colors): void {
  if (!state) return;
  g.save();
  g.translate(x, y);
  g.scale(size, size);
  g.lineCap = g.lineJoin = 'round';
  g.strokeStyle = g.fillStyle = colors.css(TONE[state]);
  g.lineWidth = 2;
  g.stroke(new Path2D(SIGNS[state]));
  if (state === 'you') g.fill(new Path2D('M2 6h10.1v3.2a4.6 4.6 0 0 1 -9.2 .6Z'));
  g.restore();
}

// --------------------------------------------------------------- the place

/** Where everybody stands. With more than five, two stand on each step. */
function stairs(count: number) {
  const n = Math.max(1, count);
  const two = n > 5;
  const rows = two ? Math.ceil(n / 2) : n;
  const under = two ? 0.4 : 0;
  const high = Math.min(5.8 / rows, two ? 1.7 : 2.05);
  const deep = Math.max(0.9, high * 0.62);
  return {
    n,
    two,
    rows,
    high,
    deep,
    size: two ? Math.min((high - under) / 1.36, 0.85) : Math.min(high / 1.47, 1.3),
    back: -deep * (rows - 0.5) - 0.9,
    y: (row: number) => (rows - 1 - row) * high + under,
    z: (row: number) => -(rows - 1 - row) * deep,
    edge: (y: number) => seamX(y) - 0.2,
  };
}

function ground(place: Kit, { rows, deep, back, y: floor, z: stepZ, edge }: ReturnType<typeof stairs>, isDark: boolean): Mesh {
  // The two sides, and the seam between them
  place.plane([[-FAR, -3, back], [seamX(-3), -3, back], [seamX(FAR), FAR, back], [-FAR, FAR, back]], 'night'); // prettier-ignore
  place.plane([[seamX(-3), -3, back], [FAR, -3, back], [FAR, FAR, back], [seamX(FAR), FAR, back]], 'day'); // prettier-ignore
  place.plane([[seamX(-3) - 0.05, -3, back + 0.02], [seamX(-3) + 0.05, -3, back + 0.02], [seamX(FAR) + 0.05, FAR, back + 0.02], [seamX(FAR) - 0.05, FAR, back + 0.02]], 'seam'); // prettier-ignore
  place.plane([[-FAR, 0, back], [0, 0, back], [0, 0, 9], [-FAR, 0, 9]], 'step3').plane([[0, 0, back], [FAR, 0, back], [FAR, 0, 9], [0, 0, 9]], 'dayfloor'); // prettier-ignore
  place.plane([[-0.045, 0.006, back], [0.045, 0.006, back], [0.045, 0.006, 9], [-0.045, 0.006, 9]], 'seam'); // prettier-ignore
  const sun = isDark ? [1.35, 1.5] : [1.3, 5.15];
  (['day1', 'day2', 'sunface'] as const).forEach((color, i) => place.add(new CircleGeometry([1.9, 1.38, 0.9][i], 56), color, at(sun[0], sun[1], back + 0.05 + i * 0.16), false));
  const star = (x: number, y: number, r: number, color = 'star') => {
    const q = 0.28 * r;
    const z = back + 0.1;
    place.plane([[x, y + r, z], [x + q, y + q, z], [x + r, y, z], [x + q, y - q, z], [x, y - r, z], [x - q, y - q, z], [x - r, y, z], [x - q, y + q, z]], color); // prettier-ignore
  };
  for (const [x, y, r] of [[-3.1, 6.5, 0.07], [-2.3, 6.05, 0.055], [-1.75, 6.7, 0.08], [-2.7, 7.1, 0.05], [-4.7, 5.2, 0.06], [-5.6, 6.6, 0.08], [-6.6, 5.4, 0.06]]) star(x, y, r); // prettier-ignore
  if (isDark) for (const [x, y, r] of [[0.1, 6.6, 0.07], [1, 5.9, 0.1], [0.4, 4.9, 0.06], [1.5, 7, 0.06], [2.6, 6.2, 0.08], [3.4, 5, 0.06]]) star(x, y, r, 'sunface'); // prettier-ignore
  // The moon: what is between two circles
  const arc = (x: number, r: number, from: number, long: number) =>
    Array.from({ length: 27 }, (_, i): Rgb => {
      const angle = from + (i / 26) * long;
      return [x + r * Math.cos(angle), 6.2 + r * Math.sin(angle), back + 0.1];
    });
  const [outer, inner] = [arc(-3.75, 0.29, 0.72, 4.84), arc(-3.62, 0.24, 1.12, 4.04)];
  for (let i = 0; i < 26; i++) place.plane([outer[i], outer[i + 1], inner[i + 1], inner[i]], 'moon');
  for (let row = 0; row < rows; row++) {
    const y = floor(row);
    if (y < 0.01) continue;
    const x = edge(y);
    const z = stepZ(row) + deep / 2;
    place.box((x - FAR) / 2, y / 2, (z + back) / 2, FAR + x, y, z - back, (rows - row) % 2 ? 'step1' : 'step2');
    place.box((x - FAR) / 2 + 0.02, y - 0.035, (z + back) / 2 + 0.03, FAR + x, 0.075, z - back, 'lip');
  }
  for (let i = 0; i < 13; i++) place.add(new SphereGeometry(0.13, 16, 8, 0, TURN, 0, Math.PI / 2), i % 2 ? 'live' : 'lip', at(-0.55 - i * 0.46, 0, 1.75));
  place.add(new SphereGeometry(1.55, 36, 20), 'hill2', at(1.95, -0.75, -0.8)).add(new SphereGeometry(1.2, 36, 20), 'hill', at(1.12, -0.72, 0.3));
  return place.mesh();
}

/** One singer with what is said beside them. */
interface Person {
  i: number;
  state: Doing;
  all: Group;
  head: Mesh;
  headY: number;
  body: Mesh;
  /** Where the voice comes from, and how far it goes. */
  mouth: Vector3;
  far: number;
}

const between = (x: number, low: number, high: number) => Math.max(low, Math.min(high, x));

/** The scene of the look "Two choirs". */
export function choirs(chats: OnStage[], colors: Colors, isDark: boolean, font: string): Play {
  const scene = new Scene();
  const camera = new PerspectiveCamera(24, 0.77, 1, 90);
  const material = flat();
  const s = stairs(chats.length);
  const { two, size } = s;
  /** Rounder when there are few singers. */
  const kit = () => new Kit(colors, material, two ? 0.62 : 1);
  scene.background = new Color().setStyle(colors.css('night'), SRGBColorSpace);
  scene.add(ground(kit(), s, isDark), yourself(kit(), kit()));

  const letters = (g: CanvasRenderingContext2D, big: number, weight = 800) => {
    g.font = `${weight} ${big}px ${font}`;
    g.textBaseline = 'alphabetic';
  };
  const hits: Mesh[] = [];
  const people = chats.map((chat, i): Person => {
    const role = cast(chat.who);
    const { state } = chat;
    const row = two ? Math.floor(i / 2) : i;
    const y = s.y(row);
    const z = s.z(row);
    const right = s.edge(y);
    const cell = two ? (right - LEFT) / 2 : right - LEFT;
    const x0 = LEFT + (two && i % 2 ? cell : 0);
    const x = two ? x0 + 0.62 + (i % 2) * 0.14 : right - 0.8 * Math.max(size, 0.8);
    const neck = NECK[role[0]];
    const body = bodyOf(kit(), role, state);
    const head = headOf(kit(), role, state);
    const headY = state === 'done' ? 0.58 : neck + HEAD;
    head.position.y = headY;
    if (state === 'live') head.rotation.set(-0.12, 0.55, -0.1);
    if (state === 'done') head.rotation.set(0.16, 0.15, 0);
    const all = new Group();
    all.add(body, head);
    all.position.set(x, y, z);
    all.scale.setScalar(size);
    scene.add(all);

    const room = two ? cell - 0.25 : x - 0.5 * size - x0;
    const tall = two ? 0.4 : Math.min(1.2, s.high - 0.15);
    const said = plate(room, tall, (g) => {
      const big = two ? 14 : s.n > 4 ? 16 : 19;
      letters(g, big);
      const all = fold(g, chat.title, room * 100 - (two ? 20 : 2), two ? 2 : 3);
      g.fillStyle = colors.css('white');
      let ty = two ? 15 : (tall * 100 - all.length * big * 1.14 - 24) / 2 + big * 0.9;
      if (two) sign(g, state, 0, ty - 12, 1, colors);
      for (const line of all) {
        g.fillText(line, two && state ? 20 : 0, ty);
        ty += big * 1.14;
      }
      if (two || !state) return;
      sign(g, state, 0, ty - 6, 1.05, colors);
      letters(g, 14.5, 600);
      g.fillStyle = colors.css(TONE[state]);
      g.fillText(SAYS[state], 21, ty + 7);
    });
    if (said) {
      said.position.set(x0 + room / 2, two ? y - 0.3 : y + (s.high - 0.1) / 2 + 0.02, two ? z + s.deep / 2 + 0.04 : z - s.deep / 2 + 0.05);
      scene.add(said);
    }
    const hit = new Mesh(new BoxGeometry(cell, s.high * 0.96, 0.5));
    hit.visible = false;
    hit.position.set(x0 + cell / 2, two ? y + s.high / 2 - 0.4 : y + s.high / 2, z);
    hit.userData.i = i;
    scene.add(hit);
    hits.push(hit);

    const mouth = v(x + 0.2 * size, y + (neck + 0.13) * size, z + 0.2);
    // Whoever is next to the day is heard there.
    const isNext = !two || i % 2 === 1 || i === s.n - 1;
    return { i, state, all, head, headY, body, mouth, far: isNext ? seamX(mouth.y) - mouth.x + (row === s.rows - 1 ? 0.34 : 1.25) : 0.7 };
  });
  const label = plate(0.6, 0.34, (g) => {
    letters(g, 26);
    g.fillStyle = colors.css('ink');
    g.fillText('You', 4, 25);
  });
  if (label) {
    label.position.set(1, 0.2, 1.46);
    label.rotation.x = -0.62;
    scene.add(label);
  }

  // The rings of sound are drawn in one go. They change their color at the seam.
  const singing = people.filter((p) => p.state === 'live');
  const count = Math.max(1, singing.length * RINGS);
  const rings = new InstancedMesh(new TorusGeometry(1, 0.085, 8, 40), material, count);
  const tint = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
  rings.geometry.setAttribute('tint', tint);
  rings.frustumCulled = false;
  rings.visible = singing.length > 0;
  scene.add(rings);
  const [near, over] = [colors.rgb('live'), colors.rgb('daysound')];
  const m = new Matrix4();
  const lean = new Quaternion().setFromEuler(new Euler(0, 0.98, 0));
  const sound = (t: number) => {
    singing.forEach(({ mouth, far }, a) => {
      const seam = seamX(mouth.y) - mouth.x;
      for (let j = 0; j < RINGS; j++) {
        const gone = (t * 0.16 + j / RINGS + a * 0.07) % 1;
        const x = 0.16 + gone * far;
        const big = (0.13 + gone * 0.27) * Math.min(1, gone * 9) * Math.min(1, (1 - gone) * 18) * (two ? 0.8 : 1);
        rings.setMatrixAt(a * RINGS + j, m.compose(v(mouth.x + x, mouth.y + gone * 0.1, mouth.z + 0.1), lean, v(big, big, big)));
        tint.setXYZ(a * RINGS + j, ...(x < seam ? near : over));
      }
    });
    rings.instanceMatrix.needsUpdate = tint.needsUpdate = true;
  };

  // The camera swings around the seam. It begins a little to the side, and comes to the middle.
  const middle = v(-1.24, 2.95, -s.deep * (s.rows - 1) * 0.35);
  const now = { yaw: 0.24, tip: 0.13 };
  const want = { yaw: 0.03, tip: 0.13 };
  const held = { yaw: 0.03, tip: 0.13 };
  let away = 18;
  const aim = () => {
    const { yaw, tip } = now;
    camera.position.set(middle.x + Math.sin(yaw) * Math.cos(tip) * away, middle.y + Math.sin(tip) * away, middle.z + Math.cos(yaw) * Math.cos(tip) * away);
    camera.lookAt(middle);
  };
  return {
    scene,
    camera,
    hits,
    size(w, h) {
      const half = Math.tan(((camera.fov / 2) * Math.PI) / 180);
      away = Math.max(7.75 / 2 / half, 5.8 / 2 / half / (w / h));
    },
    drag(dx, dy, done) {
      want.yaw = between(held.yaw - dx * 0.0035, -0.62, 0.62);
      want.tip = between(held.tip + dy * 0.0016, 0.05, 0.34);
      if (done) Object.assign(held, want);
    },
    update(t, moving) {
      const step = moving ? 0.12 : 1;
      now.yaw += (want.yaw - now.yaw) * step;
      now.tip += (want.tip - now.tip) * step;
      aim();
      for (const p of people) {
        if (p.state === 'live') {
          const beat = Math.sin((moving ? t : 0) * 3.4 + p.i * 1.7);
          p.head.position.y = p.headY + beat * 0.012;
          p.head.rotation.z = -0.1 + beat * 0.05;
          p.body.scale.y = 1 + beat * 0.012;
        }
        // Whoever waits keeps looking at the user.
        if (p.state === 'you') p.head.rotation.set(-now.tip * 0.6, Math.atan2(camera.position.x - p.all.position.x, camera.position.z - p.all.position.z), 0);
      }
      if (singing.length) sound(moving ? 1.3 + t : 1.3);
      return singing.length > 0 || Math.abs(want.yaw - now.yaw) + Math.abs(want.tip - now.tip) > 0.001;
    },
  };
}
