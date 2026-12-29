import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  EdgesGeometry,
  Euler,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from 'three';
import type { Doing, Role } from '../../../choirs/cast';

// The singers in 3D, from simple solids in flat colors with one hard step of shade, and words on a plate. The measures are those of the drawing,
// 100 to 1.

/** Where the neck of each robe is. */
export const NECK = { cone: 0.66, dome: 0.52, tall: 0.84, wide: 0.6 };
export const HEAD = 0.2;
/** Those that have a sleeve of another color than the robe. */
const SLEEVES: Record<string, string> = { pink: 'pink2', lilac: 'lilac2', mint: 'mint2', sky: 'sky2', white: 'cream2', coral: 'coral2' };
export const TURN = Math.PI * 2;

export const at = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => new Matrix4().compose(new Vector3(x, y, z), new Quaternion(), new Vector3(sx, sy, sz));
export const turned = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => new Matrix4().makeRotationFromEuler(new Euler(rx, ry, rz)).setPosition(x, y, z);
export const v = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
/** One material for everything. Colors go out as they are written, lit or in shade, with nothing in between. */
export const flat = () =>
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

export type Rgb = [number, number, number];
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
export class Kit {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly tint: number[] = [];
  private readonly edges: number[] = [];

  /** `round`: how smooth its balls are. `lines`: draws the edges of the solids, two points for each, where colors don't tell the parts apart. */
  constructor(
    private readonly colors: Colors,
    private readonly material: ShaderMaterial,
    private readonly round: number,
    private readonly lines?: (edges: number[]) => Mesh,
  ) {}

  add(geometry: BufferGeometry, color: string, m?: Matrix4, isLit = true, hasEdges = isLit): this {
    if (m) geometry.applyMatrix4(m);
    if (this.lines && hasEdges) {
      // The sides of a small ball are not edges.
      const edges = new EdgesGeometry(geometry, 60);
      for (const x of edges.attributes.position.array) this.edges.push(x);
      edges.dispose();
    }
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
    // Its ends are inside of the balls.
    this.add(new CylinderGeometry(r, r, long, parts, 1, true), color, m, true, false);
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
    const all = new Mesh(g, this.material);
    if (this.lines && this.edges.length) all.add(this.lines(this.edges));
    return all;
  }
}

// ------------------------------------------------------------- the singers

/** A head. The middle of it is 0 0 0. */
export function headOf(k: Kit, [, , , skin, hair, color]: Role, state: Doing): Mesh {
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

/** `written`: the color of the question on the sign. */
export function bodyOf(k: Kit, [robe, color, trim, skin]: Role, state: Doing, written = 'ink'): Mesh {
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
    // Without shade and lines: it is too small for them.
    k.add(new TorusGeometry(0.055, 0.02, 7, 14, 4.1), written, turned(0.49, y + 0.045, 0.125, 0, 0, -1.2), false);
    k.add(new CylinderGeometry(0.02, 0.02, 0.05, 7), written, at(0.49, y - 0.03, 0.125), false);
    k.add(new SphereGeometry(0.026, 10, 7), written, at(0.49, y - 0.1, 0.125), false);
    arm(v(-wide, shoulder, 0.02), v(-wide - 0.1, shoulder - 0.24, 0.08));
    hand(-wide - 0.11, shoulder - 0.28, 0.09);
  } else {
    for (const d of [-1, 1]) arm(v(d * wide, shoulder, 0.02), v(d * 0.06, shoulder - 0.2, front + 0.08));
    hand(0, shoulder - 0.21, front + 0.1);
  }
  return k.mesh();
}

/** The user, with the baton. */
export function yourself(body: Kit, head: Kit): Group {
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
export function plate(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): Mesh | undefined {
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
