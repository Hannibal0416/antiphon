import {
  BackSide,
  BoxGeometry,
  BufferGeometry,
  Color,
  DoubleSide,
  EdgesGeometry,
  ExtrudeGeometry,
  Euler,
  Float32BufferAttribute,
  Group,
  LatheGeometry,
  LineSegments,
  Matrix3,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShaderMaterial,
  type Object3D,
  type ShaderMaterialParameters,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  SRGBColorSpace,
  Vector2,
  Vector3,
} from 'three';
import { cast, lines } from '../../../choirs/cast';
import type { Road } from '../../../road/stops';
import { type OnStage, SAYS } from '../../../choirs/home';
import { type Add, ball, buildHouse, cone, cube, type Ink, tube } from './houses';
import { bodyOf, type Colors, HEAD, headOf, Kit, NECK, plate, TURN, turned, v } from './people';
import type { Play } from './stage';

// The road of "Choir walk" and "Ink walk" with depth. The land and the houses are one ink on paper: shaders hatch them where there is shade, and the same solids
// once more, a little larger and seen from behind, are the line around them. The singers are only paper with such lines.

/** From one singer to the next. Every second one stands at the far side of the road. */
const STEP = 4.9;
const [NEAR, FAR] = [1.3, -5.3];
/** How the camera looks: in degrees across, and how far down. */
const FIELD = 30;
const DOWN = 0.31;
/** How large the houses are. */
const BIG = 1.12;
/** How large a singer is. */
const SIZE = 1.95;
/** The board with the title. */
const [BOARD_WIDE, BOARD_HIGH] = [2.95, 1.42];

/** Where the user is in it. */
export interface Way {
  /** The middle of what is seen, where it goes to, and where it was when the user let go of it. */
  at: number;
  want: number;
  held: number;
  /** Where the walker is. */
  walker: number;
}

type Three = [x: number, y: number, z: number];
const [PAPER, INK] = [0, 3];

// --------------------------------------------------------------- the inks

/** uPx: how large a pixel is at a distance of 1. uGo: how much is hatched where somebody works. */
const COMMON = 'uniform vec3 uInk, uPaper; uniform vec2 uRes; uniform float uPx, uT, uGo;\n';

function inks(colors: Colors) {
  const uniforms = {
    uInk: { value: new Vector3(...colors.rgb('pen')) },
    uPaper: { value: new Vector3(...colors.rgb('sheet')) },
    uRes: { value: new Vector2(1, 1) },
    uPx: { value: 0.002 },
    uT: { value: 0 },
    uGo: { value: 1 },
  };
  const material = (vertex: string, fragment: string, more: ShaderMaterialParameters = {}) =>
    new ShaderMaterial({ uniforms, vertexShader: COMMON + vertex, fragmentShader: COMMON + fragment, ...more });
  return {
    uniforms,
    /** aO is the foot of the thing: the lines are fixed to it, so they don't swim when the camera moves. aP: the kind of ink, the first line and how many there are. */
    solid: material(
      `attribute vec3 aP, aO; varying vec3 vN, vO, vP; varying float vD;
      void main() {
        vN = normalize(mat3(modelMatrix) * normal); vP = aP; vec4 p = modelViewMatrix * vec4(position, 1.);
        vO = p.xyz - (modelViewMatrix * vec4(aO, 1.)).xyz; vD = -p.z; gl_Position = projectionMatrix * p;
      }`,
      `varying vec3 vN, vO, vP; varying float vD;
      float ln(float v, float th, float aa) { float d = abs(fract(v) - .5) * 2.; return 1. - smoothstep(th - aa, th + aa, d); }
      void main() {
        float shade = clamp(.62 - dot(normalize(vN), normalize(vec3(-.62, .62, .5))) * .62, 0., 1.);
        float w = .10 * sin(dot(vO, vec3(3.1, 4.7, 0.))), v = dot(vO, vec3(.80, .60, 0.)) * 10.5 + w, aa = vD * uPx * 16., v2 = dot(vO, vec3(-.55, .83, 0.)) * 9.5 - w, a = 0.;
        if (vP.x > 3.5) { float on = step(floor(v), vP.y + uGo * (vP.z + 1.)); a = max(ln(v, .20 + .46 * shade, aa) * on, shade > .60 ? ln(v2, .12 + .35 * shade, aa) * on : 0.); }
        else if (vP.x > 2.5) a = 1.;
        else if (vP.x > 1.5) a = 1. - ln(v, clamp(.46 - shade, 0., .4), aa) * step(shade, .42);
        else if (vP.x > .5) a = max(ln(v, .62 * shade, aa) * step(.34, shade), shade > .74 ? ln(v2, .4 * shade, aa) : 0.);
        gl_FragColor = vec4(mix(uPaper, uInk, a), 1.);
      }`,
    ),
    /** aF: the way out of the solid. aW: how wide the line is, minus = dashed. */
    outline: material(
      `attribute vec3 aF; attribute float aW; varying float vW;
      void main() {
        vW = aW; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.); vec2 d = (projectionMatrix * modelViewMatrix * vec4(aF, 0.)).xy * uRes; float l = length(d);
        p.xy += (l > 0. ? d / l : d) * 2. * abs(aW) * clamp(30. / p.w, .75, 1.35) / uRes * p.w; p.z += .0012 * p.w; gl_Position = p;
      }`,
      `varying float vW;
      void main() { if (vW < 0. && mod(gl_FragCoord.x + gl_FragCoord.y, 11.) < 5.) discard; gl_FragColor = vec4(uInk, 1.); }`,
      { side: BackSide },
    ),
    /** The edges of a solid. aC: 1 on ink, so in the color of the paper, minus = dashed. */
    edge: material(
      `attribute float aC; varying float vC;
      void main() { vC = aC; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.); p.z -= .0009 * p.w; gl_Position = p; }`,
      `varying float vC;
      void main() { if (vC < 0. && mod(gl_FragCoord.x + gl_FragCoord.y, 11.) < 5.) discard; gl_FragColor = vec4(mix(uInk, uPaper, max(vC, 0.)), 1.); }`,
    ),
    /** Flat strokes. aS: which way the stroke goes, and half of how wide it is on this side. aM: how far it swings, and in which phase. */
    stroke: material(
      `attribute vec4 aS; attribute vec2 aM;
      void main() {
        vec3 q = position; q.y += aM.x * sin(aM.y - uT * 4.2); vec4 c = projectionMatrix * modelViewMatrix * vec4(q, 1.);
        vec2 d = normalize((projectionMatrix * modelViewMatrix * vec4(aS.xyz, 0.)).xy * uRes + 1e-6);
        c.xy += vec2(-d.y, d.x) * aS.w * clamp(26. / c.w, .55, 1.5) / uRes * 2. * c.w; c.z -= .0006 * c.w; gl_Position = c;
      }`,
      'void main() { gl_FragColor = vec4(uInk, 1.); }',
      { side: DoubleSide },
    ),
    /** aD: how far it is under the edge of its hill. aL: how long the shade is there. */
    hill: material(
      `attribute float aD, aL; varying float vD, vL, vZ; varying vec2 vX;
      void main() { vD = aD; vL = aL; vX = position.xy; vec4 p = modelViewMatrix * vec4(position, 1.); vZ = -p.z; gl_Position = projectionMatrix * p; }`,
      `varying float vD, vL, vZ; varying vec2 vX;
      void main() {
        float px = vZ * uPx, v = (vX.x + vX.y * .42) / (px * 6.2), j = fract(sin(floor(v) * 91.7) * 431.), d = abs(fract(v) - .5) * 2., a = vD < px * 1.5 ? 1. : 0.;
        if (vD < vL * (.75 + .5 * j) && vL > .05) a = max(a, 1. - smoothstep(.10, .34, d));
        gl_FragColor = vec4(mix(uPaper, uInk, a), 1.);
      }`,
      { side: DoubleSide },
    ),
    /** What lies on the ground. aG: 0 the road and 1 a shadow, then across and along. */
    ground: material(
      `attribute vec3 aG; varying vec3 vG, vW; varying float vD;
      void main() { vG = aG; vW = position; vec4 p = modelViewMatrix * vec4(position, 1.); vD = -p.z; gl_Position = projectionMatrix * p; }`,
      `varying vec3 vG, vW; varying float vD;
      void main() {
        float px = vD * uPx, a = 0.;
        if (vG.x > .5) {
          if (length(vG.yz) > 1.) discard;
          a = 1. - smoothstep(.2, .55, abs(fract((vW.z + vW.x * .12) * 5.2) - .5) * 2.); if (a < .5) discard;
        } else {
          float e = (1. - abs(vG.y)) * 1.05; a = e < px * (vG.y > 0. ? 4.2 : 2.4) ? 1. : 0.;
          float r = floor(vG.z * 1.15), j = fract(sin(r * 37.7) * 91.3); if (abs(vG.y - (j - .5) * .7) < px * 1.1 && fract(vG.z * 1.15) < .22 + .16 * j) a = 1.;
        }
        gl_FragColor = vec4(mix(uPaper, uInk, a), 1.);
      }`,
      { side: DoubleSide },
    ),
    sun: material(
      `varying vec2 vU; varying float vD;
      void main() { vU = uv * 2. - 1.; vec4 p = modelViewMatrix * vec4(position, 1.); vD = -p.z; gl_Position = projectionMatrix * p; }`,
      `varying vec2 vU; varying float vD;
      void main() {
        float r = length(vU) * 3.2, px = vD * uPx; if (r > 2.6) discard;
        float y = (vU.y * 3.2 + 2.6) / 5.2, v = pow(y, .8) * 13., a = r > 2.6 - px * 2. ? 1. : 0.;
        a = max(a, 1. - smoothstep(.12, .30, abs(fract(v) - .5) * 2. * (y + .35))); gl_FragColor = vec4(mix(uPaper, uInk, a), 1.);
      }`,
    ),
    /** A singer: in the ink or the paper that it was made with. Where a part of it turns away from us is a line, so an arm can be seen in front of the robe. */
    person: material(
      `attribute vec3 tint; varying vec3 vT, vN, vE;
      void main() { vT = tint; vN = mat3(modelViewMatrix) * normal; vec4 p = modelViewMatrix * vec4(position, 1.); vE = -p.xyz; gl_Position = projectionMatrix * p; }`,
      `varying vec3 vT, vN, vE;
      void main() {
        float l = length(vN), to = abs(dot(vN / max(l, 1e-5), normalize(vE))), a = 1. - smoothstep(1.2, 2.2, to / max(fwidth(to), 1e-5));
        gl_FragColor = vec4(mix(vT, uInk, l > .3 ? a : 0.), 1.);
      }`,
      { side: DoubleSide },
    ),
    /** The line around a singer. */
    around: new ShaderMaterial({
      side: BackSide,
      uniforms: { uRes: uniforms.uRes, uInk: uniforms.uInk },
      vertexShader: `uniform vec2 uRes;
      void main() {
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.); vec2 d = (projectionMatrix * modelViewMatrix * vec4(normal, 0.)).xy * uRes; float l = length(d);
        p.xy += (l > 0. ? d / l : d) * 5.4 * clamp(30. / p.w, .7, 1.3) / uRes * p.w; p.z += .0007 * p.w; gl_Position = p;
      }`,
      fragmentShader: 'uniform vec3 uInk; void main() { gl_FragColor = vec4(uInk, 1.); }',
    }),
  };
}
type Inks = ReturnType<typeof inks>;

const numbers = (all: number[], size: number) => new Float32BufferAttribute(all, size);
/** A mesh with these attributes. It is always drawn, because the shaders move what is in it. */
function meshOf(material: ShaderMaterial, attributes: Record<string, [all: number[], size: number]>, index?: number[]): Mesh {
  const g = new BufferGeometry();
  for (const [name, [all, size]] of Object.entries(attributes)) g.setAttribute(name, numbers(all, size));
  if (index) g.setIndex(index);
  const m = new Mesh(g, material);
  m.frustumCulled = false;
  return m;
}
/** The two triangles between the last two pairs of points of a ribbon, whose last one is `k`. */
const ribbon = (k: number) => [k - 2, k - 1, k, k - 1, k + 1, k];

/** Many simple solids become one mesh, with the lines around them. */
class Workshop {
  private readonly at: number[] = [];
  private readonly normals: number[] = [];
  private readonly feet: number[] = [];
  private readonly how: number[] = [];
  private readonly out: number[] = [];
  private readonly wide: number[] = [];
  private readonly edges: number[] = [];
  private readonly edgeColors: number[] = [];

  /** `on`: where the whole thing is that this is a part of. */
  add(geometry: BufferGeometry, at: Three, turn: Three | undefined, ink: Ink, outline: number, on?: Matrix4, edges = 28): void {
    const own = new Matrix4().compose(v(...at), new Quaternion().setFromEuler(new Euler(...(turn ?? [0, 0, 0]))), v(1, 1, 1));
    const full = on ? on.clone().multiply(own) : own;
    const foot = on ? v().applyMatrix4(on) : v(...at);
    const lines = edges ? new EdgesGeometry(geometry, edges) : undefined;
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    const { position, normal } = g.attributes;
    const turning = new Matrix3().getNormalMatrix(full);
    const point = (from: typeof position, i: number) => v(from.getX(i), from.getY(i), from.getZ(i));
    // A corner goes out in the middle of its sides, or the line around it would be open there.
    const corners = new Map<string, Vector3>();
    const corner = (i: number) => [position.getX(i), position.getY(i), position.getZ(i)].map((x) => Math.round(x * 500)).join();
    for (let i = 0; i < position.count; i++) {
      const sum = corners.get(corner(i)) ?? v();
      corners.set(corner(i), sum.add(point(normal, i)));
    }
    const first = this.at.length / 3;
    let [low, high] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (let i = 0; i < position.count; i++) {
      const p = point(position, i).applyMatrix4(full);
      this.at.push(...p.toArray());
      this.normals.push(...point(normal, i).applyMatrix3(turning).normalize().toArray());
      this.out.push(...corners.get(corner(i))!.clone().applyMatrix3(turning).normalize().toArray());
      this.feet.push(...foot.toArray());
      this.wide.push(outline);
      // Which of the lines of the shader goes through it
      const { x, y, z } = p.sub(foot);
      const line = (x * 0.8 + (y * Math.cos(DOWN) - z * Math.sin(DOWN)) * 0.6) * 10.5;
      [low, high] = [Math.min(low, line), Math.max(high, line)];
      this.how.push(typeof ink === 'function' ? ink(Math.floor(i / 3)) : ink, 0, 0);
    }
    for (let i = first; i < this.at.length / 3; i++) {
      this.how[i * 3 + 1] = Math.floor(low);
      this.how[i * 3 + 2] = Math.ceil(high - low);
    }
    if (lines) {
      const all = lines.attributes.position;
      for (let i = 0; i < all.count; i++) {
        this.edges.push(...point(all, i).applyMatrix4(full).toArray());
        this.edgeColors.push(ink === INK ? 1 : outline < 0 ? -1 : 0);
      }
      lines.dispose();
    }
    if (g !== geometry) g.dispose();
    geometry.dispose();
  }

  into(scene: Object3D, { solid, outline, edge }: Inks): void {
    scene.add(meshOf(solid, { position: [this.at, 3], normal: [this.normals, 3], aO: [this.feet, 3], aP: [this.how, 3] }));
    scene.add(meshOf(outline, { position: [this.at, 3], aF: [this.out, 3], aW: [this.wide, 1] }));
    const g = new BufferGeometry();
    g.setAttribute('position', numbers(this.edges, 3));
    g.setAttribute('aC', numbers(this.edgeColors, 1));
    const all = new LineSegments(g, edge);
    all.frustumCulled = false;
    scene.add(all);
  }
}

/** Lines with a width in pixels, which can swing. */
class Strokes {
  private readonly at: number[] = [];
  private readonly side: number[] = [];
  private readonly swing: number[] = [];
  private readonly index: number[] = [];

  add(points: Three[], width: number, swing?: (t: number, p: Three) => [far: number, phase: number]): void {
    const first = this.at.length / 3;
    points.forEach((p, i) => {
      const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
      for (const side of [-1, 1]) {
        this.at.push(...p);
        this.side.push(b[0] - a[0], b[1] - a[1], b[2] - a[2], (side * width) / 2);
        this.swing.push(...(swing?.(i / (points.length - 1), p) ?? [0, 0]));
      }
      if (i) this.index.push(...ribbon(first + i * 2));
    });
  }
  mesh = ({ stroke }: Inks): Mesh => meshOf(stroke, { position: [this.at, 3], aS: [this.side, 4], aM: [this.swing, 2] }, this.index);
}

// ------------------------------------------------------------ the land

/** The road swings between the near and the far singers. */
function roadZ(x: number): number {
  const c = Math.cos((x / STEP) * Math.PI);
  return -0.1 + 3.3 * c * (1.35 - 0.35 * c * c);
}

/** The road, and a shadow under each singer. */
function groundOf(from: number, to: number, stops: { x: number; z: number }[], { ground }: Inks): Mesh {
  const [at, how, index]: number[][] = [[], [], []];
  let along = 0;
  let count = 0;
  for (let x = from; x <= to; x += 0.35, count++) {
    const z = roadZ(x);
    const slope = (roadZ(x + 0.05) - roadZ(x - 0.05)) / 0.1;
    const long = Math.hypot(1, slope);
    if (count) along += Math.hypot(0.35, z - roadZ(x - 0.35));
    for (const side of [-1, 1]) {
      at.push(x - (slope / long) * side * 0.66, 0.012, z + (side * 0.66) / long);
      how.push(0, side, along);
    }
    if (count) index.push(...ribbon(count * 2));
  }
  for (const { x, z } of stops) {
    const first = at.length / 3;
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { at.push(x + 0.55 + sx * 1.75, 0.02, z + 0.05 + sz * 1.05); how.push(1, sx, sz); } // prettier-ignore
    index.push(...ribbon(first + 2));
  }
  return meshOf(ground, { position: [at, 3], aG: [how, 3] }, index);
}

/** Hills as flat as paper, one behind the other. */
function hillsOf(from: number, to: number, { hill }: Inks): Mesh {
  const [at, below, long, index]: number[][] = [[], [], [], []];
  const layers = [[-34, 2.6, 2.3, 0.13, 1.5, 1.8], [-25, 1.5, 1.2, 0.21, 4, 1.3], [-17, 0.95, 0.75, 0.3, 0.6, 0.9], [-10.5, 0.45, 0.36, 0.42, 2.2, 0.55]]; // prettier-ignore
  for (const [z, y, high, often, phase, shade] of layers) {
    const first = at.length / 3;
    let count = 0;
    for (let x = from - 22; x <= to + 22; x += 0.45, count++) {
      const top = y + high * Math.sin(x * often + phase) + high * 0.36 * Math.sin(x * often * 2.3 + phase * 2);
      at.push(x, top, z, x, -2, z);
      below.push(0, top + 2);
      const l = shade * 1.5 * Math.max(0, Math.sin(x * often * 1.7 + phase * 3)) ** 1.3 + 0.06;
      long.push(l, l);
      if (count) index.push(...ribbon(first + count * 2));
    }
  }
  return meshOf(hill, { position: [at, 3], aD: [below, 1], aL: [long, 1] }, index);
}

/** A leaf close to the eye, with veins. */
function leaf(shop: Workshop, x: number, z: number, long: number, turn: number): void {
  const s = new Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(-long * 0.2, long * 0.3, -long * 0.17, long * 0.72, 0, long);
  s.bezierCurveTo(long * 0.17, long * 0.72, long * 0.2, long * 0.3, 0, 0);
  shop.add(new ShapeGeometry(s, 8), [x, -0.35, z], [-0.2, 0, turn], 3, 0, undefined, 0);
  const on = turned(x, -0.35, z, -0.2, 0, turn);
  shop.add(cube(0.035, long * 0.86, 0.01), [0, long * 0.47, 0.03], undefined, 0, 0, on, 0);
  for (const k of [0.36, 0.5, 0.64]) for (const side of [-1, 1]) shop.add(cube(0.026, long * 0.15, 0.01), [side * long * 0.05, long * (k + 0.05), 0.03], [0, 0, side * -0.85], 0, 0, on, 0);
}

/** Wires on poles, and birds that sit on them like notes. They swing over whoever sings. */
function wires(shop: Workshop, strokes: Strokes, to: number, loud: (x: number) => number, chance: () => number): void {
  const y = (x: number, k: number) => 6.35 + k * 0.27 - 0.75 * (1 - ((((((x - 2.2) / 9.8) % 1) + 1) % 1) * 2 - 1) ** 2);
  for (let x = 2.2 - 19.6; x < to + 9; x += 9.8) {
    shop.add(tube(0.07, 0.09, 8, 6), [x, 3.9, -8], undefined, 3, 0.6, undefined, 0);
    for (const h of [6.45, 7.05, 7.55]) shop.add(cube(1.1, 0.09, 0.09), [x, h, -8], undefined, 3, 0.3, undefined, 0);
  }
  for (let k = 0; k < 5; k++) {
    const points: Three[] = [];
    for (let x = -18; x < to + 8; x += 0.22) points.push([x, y(x, k), -8]);
    strokes.add(points, 1.7, (_, [x]) => [loud(x), x * 3.1]);
  }
  for (let i = 0, x = -5.4; x < to; i++, x += 2.3 + chance() * 4) {
    const h = y(x, 1 + ((i * 2) % 4)) + 0.17;
    const looks = i % 3 ? 1 : -1;
    shop.add(ball(0.19, 9, 7).scale(1.35, 0.9, 0.8), [x, h, -8], [0, 0, 0.25 * looks], 3, 0.4, undefined, 0);
    shop.add(ball(0.12, 8, 6), [x + 0.24 * looks, h + 0.17, -8], undefined, 3, 0.4, undefined, 0);
    shop.add(cone(0.045, 0.16, 5), [x + 0.41 * looks, h + 0.17, -8], [0, 0, -1.57 * looks], 3, 0, undefined, 0);
    shop.add(cube(0.42, 0.07, 0.1), [x - 0.38 * looks, h - 0.09, -8], [0, 0, 0.42 * looks], 3, 0, undefined, 0);
  }
}

// ---------------------------------------------------------- the people

/** The user with the baton, on legs that walk. */
function walkerOf(kit: () => Kit, solid: (k: Kit) => Group) {
  const [body, head] = [kit(), kit()];
  body.drum(0.16, 0.3, 0.11, 0.47, 'coat').ball(0, 0.34, 0.235, 0.025, 'sun').ball(0, 0.22, 0.285, 0.025, 'sun');
  body.limb(v(-0.15, 0.5, 0.05), v(-0.38, 0.68, 0.14), 0.052, 'coat').ball(-0.4, 0.7, 0.15, 0.062, 'cream');
  body.limb(v(-0.37, 0.66, 0.15), v(-0.54, 1, 0.17), 0.02, 'coat');
  body.limb(v(0.15, 0.5, 0.05), v(0.33, 0.33, 0.12), 0.052, 'coat').ball(0.35, 0.31, 0.13, 0.062, 'cream');
  head.ball(0, 0, 0, 0.22, 'cream', 1, 1, 1, 26).add(new SphereGeometry(0.236, 24, 12, 0, TURN, 0, 1.25), 'coat', turned(0, 0, 0, -0.3));
  head.ball(0.05, 0.16, -0.24, 0.1, 'coat', 0.8, 0.6, 1.5).ball(-0.08, 0.01, 0.212, 0.027, 'ink', 1, 1, 0.5).ball(0.08, 0.01, 0.212, 0.027, 'ink', 1, 1, 0.5);
  const smile = (part: number) => {
    const [x, y] = [-Math.cos(part * Math.PI) * 0.05, -0.075 - Math.sin(part * Math.PI) * 0.035];
    return v(x, y, Math.sqrt(0.055 - x * x - y * y));
  };
  for (let i = 0; i < 6; i++) head.limb(smile(i / 6), smile((i + 1) / 6), 0.013, 'ink', 6);
  const legs = [-0.1, 0.1].map((x) => {
    const leg = solid(
      kit()
        .limb(v(), v(0, -0.15, 0), 0.05, 'coat')
        .ball(0, -0.17, 0.04, 0.065, 'coat', 1, 0.6, 1.4),
    );
    leg.position.set(x, 0.2, 0);
    return leg;
  });
  const top = solid(head);
  top.position.y = 0.8;
  const turnedToUs = new Group();
  turnedToUs.add(solid(body), top, ...legs);
  turnedToUs.rotation.y = 1.15;
  const all = new Group();
  all.add(turnedToUs);
  all.scale.setScalar(1.75);
  return { all, legs };
}

/** What a house says without a singer: a sign or a flag stands on it, and somebody waves. `flat` and `waver`: their feet. */
function saysItself(shop: Workshop, state: OnStage['state'], top: number, flat: Matrix4, waver: Matrix4): void {
  const on = (g: BufferGeometry, at: Three, turn?: Three, ink: Ink = INK, outline = 0) => shop.add(g, at, turn, ink, outline, flat, 0);
  if (state === 'done') {
    on(tube(0.03, 0.03, 1, 6), [0, top + 0.4, 0]);
    shop.add(cube(0.85, 0.52, 0.03), [0.45, top + 0.64, 0], [0, -0.15, 0], PAPER, 1.5, flat);
    on(cube(0.2, 0.07, 0.05), [0.32, top + 0.57, 0.03], [0, -0.15, -0.8]);
    on(cube(0.38, 0.07, 0.05), [0.5, top + 0.64, 0.03], [0, -0.15, 0.85]);
  }
  if (state !== 'you') return;
  on(tube(0.035, 0.035, 0.8, 6), [0, top + 0.3, 0]);
  on(tube(0.44, 0.44, 0.1, 24), [0, top + 1.05, 0], [Math.PI / 2, 0, 0], INK, 1.6);
  on(cube(0.1, 0.34, 0.05), [0, top + 1.13, 0.06], undefined, PAPER);
  on(cube(0.11, 0.11, 0.05), [0, top + 0.82, 0.06], undefined, PAPER);
  const beside = waver.clone().scale(v(1.15, 1.15, 1.15));
  const wave = (g: BufferGeometry, at: Three, turn?: Three, ink: Ink = INK, outline = 0) => shop.add(g, at, turn, ink, outline, beside, 0);
  wave(cone(0.3, 0.85, 10), [0, 0.42, 0], undefined, INK, 1);
  wave(ball(0.23, 12, 9), [0, 0.98, 0], undefined, PAPER, 1.7);
  wave(ball(0.245, 12, 5, true), [0, 1.02, -0.02], [-0.15, 0, 0]);
  wave(ball(0.035, 6, 5), [0.04, 1, 0.21]);
  wave(ball(0.045, 6, 5), [0.12, 0.87, 0.21]);
  wave(cube(0.09, 0.5, 0.09), [0.36, 0.9, 0], [0, 0, -0.65]);
}

/** The one who walks in "Ink walk": in ink, with a quill on the cap and a scarf of five lines. */
function inkWalkerOf(all: Inks) {
  const shop = new Workshop();
  const add = (g: BufferGeometry, at: Three, turn?: Three, ink: Ink = INK, outline = 0) => shop.add(g, at, turn, ink, outline, undefined, 0);
  const coat = [[0.44, 0], [0.42, 0.1], [0.34, 0.42], [0.2, 0.68], [0.1, 0.72]].map(([x, y]) => new Vector2(x, y)); // prettier-ignore
  add(new LatheGeometry(coat, 14), [0, 0.26, 0], undefined, INK, 1);
  add(ball(0.31, 16, 12), [0.03, 1.22, 0], undefined, PAPER, 1.7);
  add(ball(0.33, 16, 7, true), [0.02, 1.27, 0], [0, 0, 0.1], INK, 0.8);
  add(tube(0.3, 0.3, 0.05, 14), [0.17, 1.3, 0.03], [0, 0, 0.06], INK, 0.8);
  for (const z of [0.12, 0.26]) add(ball(0.042, 7, 6), [0.03 + Math.sqrt(0.096 - z * z) * 0.98, 1.21, z]);
  add(ball(0.06, 8, 7), [0.265, 1.05, 0.16]);
  for (const y of [0.42, 0.62]) add(ball(0.045, 7, 6), [0.17 + (0.62 - y) * 0.3, y, 0.36 - (y - 0.42) * 0.5], undefined, PAPER);
  const quill = new Shape();
  quill.moveTo(0, 0);
  quill.bezierCurveTo(-0.12, 0.42, -0.5, 0.7, -1.02, 0.68);
  quill.bezierCurveTo(-0.95, 0.24, -0.5, -0.08, 0, 0);
  add(new ExtrudeGeometry(quill, { depth: 0.03, bevelEnabled: false, curveSegments: 8 }), [-0.08, 1.5, 0], [0, 0.2, 0], PAPER, 1.8);
  add(cube(1.1, 0.035, 0.02), [-0.53, 1.81, 0.14], [0, 0.2, 2.553]);
  for (const [x, y, r] of [[-0.42, 1.87, 1.7], [-0.63, 2, 1.8], [-0.58, 1.74, 3.1], [-0.36, 1.62, 3.1]]) add(cube(0.24, 0.025, 0.02), [x, y, 0.13], [0, 0.2, r]); // prettier-ignore
  add(tube(0.055, 0.055, 0.42, 6), [0.42, 0.88, 0.1], [0, 0, -1.05], INK, 0.5);
  const scarf = new Strokes();
  for (let k = 0; k < 5; k++) {
    const points = Array.from({ length: 14 }, (_, q): Three => [-0.12 - (q / 13) * 0.95, 0.94 - k * 0.035 + (2 - k) * 0.075 * (q / 13), 0.16]);
    scarf.add(points, 1.3, (t) => [0.11 * t, t * -5 + k * 0.15]);
  }
  const turnedToUs = new Group();
  shop.into(turnedToUs, all);
  turnedToUs.add(scarf.mesh(all));
  const legs = [-0.12, 0.14].map((z) => {
    const [hip, leg, own] = [new Group(), new Group(), new Workshop()];
    own.add(tube(0.06, 0.06, 0.32, 6), [0, -0.14, 0], undefined, INK, 0.5, undefined, 0);
    own.add(cube(0.22, 0.09, 0.14), [0.05, -0.28, 0], undefined, INK, 0.5, undefined, 0);
    // They look along x, and the legs of both walkers turn on their own x.
    const foot = new Group();
    own.into(foot, all);
    foot.rotation.y = -Math.PI / 2;
    leg.add(foot);
    hip.add(leg);
    hip.rotation.y = Math.PI / 2;
    hip.position.set(0, 0.33, z);
    turnedToUs.add(hip);
    return leg;
  });
  const whole = new Group();
  whole.add(turnedToUs);
  whole.scale.setScalar(1.12);
  return { all: whole, legs };
}

/** The scene of the looks "Choir walk" and "Ink walk". It is moved along with the mouse, and the walker comes with it. */
export function road(chats: OnStage[], colors: Colors, font: string, kind: Road, from?: Way): Play<Way> {
  const isInk = kind === 'ink';
  const all = inks(colors);
  const { uniforms } = all;
  const scene = new Scene();
  const camera = new PerspectiveCamera(FIELD, 1, 1, 160);
  scene.background = new Color().setStyle(colors.css('sheet'), SRGBColorSpace);
  let seed = 11;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  const stops = chats.map((chat, i) => ({ chat, x: i * STEP, z: i % 2 ? FAR : NEAR }));
  const last = Math.max(0, (chats.length - 1) * STEP);
  const [start, end] = [-16, last + 18];
  scene.add(groundOf(start, end, stops, all), hillsOf(start, end, all));
  const land = new Mesh(new PlaneGeometry(end - start + 70, 26), new MeshBasicMaterial({ color: scene.background }));
  land.rotation.x = -Math.PI / 2;
  land.position.set(last / 2, -0.01, 2.6);
  scene.add(land);

  const [shop, leaves, strokes] = [new Workshop(), new Workshop(), new Strokes()];
  /** The edges of a singer: the hems of the robe, and where the hair ends. */
  const edges = (ends: number[]) => {
    const drawn = new Strokes();
    for (let i = 0; i < ends.length; i += 6) drawn.add([[ends[i], ends[i + 1], ends[i + 2]], [ends[i + 3], ends[i + 4], ends[i + 5]]], 1.6); // prettier-ignore
    return drawn.mesh(all);
  };
  const kit = () => new Kit(colors, all.person, 0.75, edges);
  /** With the line around it. */
  const solid = (k: Kit | Mesh): Group => {
    const mesh = k instanceof Kit ? k.mesh() : k;
    const g = new Group();
    g.add(mesh, new Mesh(mesh.geometry, all.around));
    return g;
  };
  const letters = (g: CanvasRenderingContext2D, big: number, weight: number) => {
    g.font = `${weight} ${big}px ${font}`;
    g.textBaseline = 'alphabetic';
  };

  const hits: Mesh[] = [];
  const singing: { head: Group; y: number; i: number }[] = [];
  const sing = ({ who, state }: OnStage, x: number, z: number, i: number) => {
    const role = cast(who);
    const [body, head, singer] = [solid(bodyOf(kit(), role, state, 'sheet')), solid(headOf(kit(), role, state)), new Group()];
    head.position.y = state === 'done' ? 0.58 : NECK[role[0]] + HEAD;
    if (state === 'live') {
      head.rotation.set(-0.14, 0.3, -0.08);
      singing.push({ head, y: head.position.y, i });
    }
    singer.add(body, head);
    singer.scale.setScalar(state === 'done' ? 2.05 : SIZE);
    singer.position.set(x + 0.3, 0, z + 1.15);
    singer.rotation.y = 0.1;
    scene.add(singer);
  };
  stops.forEach(({ chat, x, z }, i) => {
    const { state } = chat;
    const waits = state === 'you';
    const outline = state ? 1.7 : -1;
    const left = x - (isInk ? 0.45 : 0.95);
    const on = new Matrix4().makeRotationY(i % 2 ? -0.3 : 0.3).scale(v(BIG, BIG, BIG)).setPosition(left, 0, z); // prettier-ignore
    const isSolid = isInk && waits;
    const add: Add = (g, at, turn, ink = PAPER, wide = isSolid ? 2.1 : outline, edges = 28) => {
      // In a house of ink, what else is ink is paper.
      const isTurned = isSolid && ink === INK;
      shop.add(g, at, turn, isTurned ? PAPER : ink, isTurned ? 1.2 : wide, on, edges);
    };
    const house = buildHouse(chat.who, add, state === 'live' ? 4 : isSolid ? 2 : PAPER);
    const board = new Matrix4().makeRotationY(-0.06).setPosition(x + (isInk ? 2.6 : 2.95), 0, z + 0.35);
    // Somebody waves beside the board, and beside a far house, because the near ones stand in front of its board.
    const waver = new Matrix4().setPosition(i % 2 ? left - 2.5 : x + 4.6, 0, z + 0.35);
    if (isInk) saysItself(shop, state, house.top * BIG, new Matrix4().setPosition(left, 0, z), waver);
    else sing(chat, x, z, i);
    if (state === 'live') {
      // Five lines come out of the mouth, or of the house.
      const mouth = (NECK[cast(chat.who)[0]] + 0.1) * SIZE;
      const [vx, vy] = house.voice.map((n) => n * BIG);
      const way = (t: number, apart: number): Three =>
        isInk ? [left + vx + t * 2.9, vy + t * 1.05 + apart * 0.14, z + 0.4] : [x + 0.6 + t * 3.1, mouth + 1.35 * Math.sin(Math.min(1, t * 2.2) * 1.57) + t * 0.75 + apart * 0.15, z + 1.5];
      for (let k = 0; k < 5; k++) {
        const points = Array.from({ length: 34 }, (_, q) => way(q / 33, (k - 2) * (0.12 + q / 33)));
        strokes.add(points, 1.8, (t) => [0.05 + 0.24 * t, t * 9.5 + k * 0.1]);
      }
    }

    for (const leg of [-0.95, 0.95]) shop.add(cube(0.09, 0.7, 0.09), [leg, 0.2, -0.05], undefined, 3, 0, board, 0);
    shop.add(cube(BOARD_WIDE, BOARD_HIGH, 0.1), [0, 1.1, 0], undefined, waits ? 3 : 0, state ? 1.9 : -1, board, 0);
    const words = plate(BOARD_WIDE - 0.06, BOARD_HIGH - 0.06, (g) => {
      letters(g, 40, 700);
      const said = lines(chat.title, (l) => g.measureText(l).width <= BOARD_WIDE * 100 - 44, 2);
      g.fillStyle = colors.css(waits ? 'sheet' : 'pen');
      let y = said.length > 1 || state ? 46 : 80;
      for (const l of said) {
        g.fillText(l, 20, y);
        y += 40;
      }
      letters(g, 30, 400);
      g.fillText(SAYS[state], 20, y + 2);
    });
    if (words) {
      words.applyMatrix4(new Matrix4().makeTranslation(0, 1.1, 0.06).premultiply(board));
      scene.add(words);
    }

    // With the sign on the house
    const [wide, high] = isInk ? [6.2, 5.4] : [5, 3.4];
    const hit = new Mesh(new BoxGeometry(wide, high, 1.8));
    hit.position.set(x + 3.7 - wide / 2, high / 2, z);
    hit.visible = false;
    hit.userData.i = i;
    hits.push(hit);
    scene.add(hit);
  });

  // Small trees between them
  for (let x = -7; x < last + 12; x += 2.7) {
    const z = -8.6 - chance() * 1.2;
    const k = 0.55 + chance() * 0.5;
    const at = x + chance();
    shop.add(ball(0.42 * k, 9, 8).scale(1, 2.7, 1), [at, 1.3 * k, z], undefined, 1, 1.2, undefined, 0);
    shop.add(tube(0.05, 0.05, 0.4, 5), [at, 0.1, z], undefined, 3, 0, undefined, 0);
  }
  const isLoud = chats.some((c) => c.state === 'live');
  const loud = (x: number) => stops.reduce((sum, stop) => sum + (stop.chat.state === 'live' ? Math.max(0, 1 - Math.abs(x - stop.x - 2.4) / 3.4) * 0.16 : 0), 0);
  wires(shop, strokes, end, loud, chance);
  // Grass, where nothing else is, and large leaves close to the eye
  for (let i = 0; i < chats.length * 6 + 16; i++) {
    const x = start + chance() * (end - start);
    const z = chance() < 0.5 ? 5 + chance() * 3.4 : -7.4 + chance() * 3;
    if (Math.abs(roadZ(x) - z) < 1.3 || stops.some((s) => Math.abs(s.x + 1 - x) < 3.2 && Math.abs(s.z - z) < 1.6)) continue;
    for (const lean of [-0.55, 0, 0.5]) strokes.add([[x, 0, z], [x + lean * 0.16, 0.16, z], [x + lean * 0.5, 0.36 - Math.abs(lean) * 0.16, z]], 1.5); // prettier-ignore
  }
  // The leaves are between two of the near houses, where they cover least.
  for (let x = -4.2; x < last + 9; x += 2 * STEP) [2.7, 3.2, 2.2].forEach((long, i) => leaf(leaves, x + i * 0.5, 9.4 + chance() * 0.4, long + chance() * 0.4, 0.35 - i * 0.42));
  shop.into(scene, all);
  const front = new Group();
  leaves.into(front, all);
  scene.add(front);
  scene.add(strokes.mesh(all));
  const sun = new Mesh(new PlaneGeometry(6.4, 6.4), all.sun);
  sun.position.set(0, 6.5, -44);
  scene.add(sun);
  const { all: walker, legs } = isInk ? inkWalkerOf(all) : walkerOf(kit, solid);
  scene.add(walker);

  // Moving along
  const [low, high] = [2.4, Math.max(2.4, last + 1.9)];
  const inside = (x: number) => Math.max(low, Math.min(high, x));
  const waiting = Math.max(0, chats.findIndex((c) => c.state === 'you')); // prettier-ignore
  const begins = inside(waiting * STEP + 2.4);
  const view: Way = from ?? { at: begins, want: begins, held: begins, walker: waiting * STEP - 4.2 };
  // There can be fewer chats than before.
  for (const k of ['at', 'want', 'held'] as const) view[k] = inside(view[k]);
  let away = 24;
  /** What one pixel is on the road. */
  let pixel = 0.02;
  let was: number | undefined;
  const beside = () => {
    const i = Math.max(0, Math.min(chats.length - 1, Math.round((view.at - 1.1) / STEP)));
    return i * STEP - (i % 2 ? 1.5 : isInk ? 2.45 : 1.45);
  };
  const aim = () => {
    camera.position.set(view.at, 3.7 + Math.sin(DOWN) * away, -1.6 + Math.cos(DOWN) * away);
    camera.lookAt(view.at, 3.7, -1.6);
    sun.position.x = view.at + 4.6;
    walker.position.set(view.walker, 0, roadZ(view.walker) + 0.1);
  };
  const stand = () => {
    for (const leg of legs) leg.rotation.x = 0;
    walker.rotation.y = -0.7;
  };
  return {
    scene,
    camera,
    hits,
    view,
    size(w, h) {
      const half = Math.tan((FIELD * Math.PI) / 360);
      away = Math.max(12.6 / (2 * half * (w / h)), 12.4 / (2 * half));
      pixel = (2 * half * away) / h;
      // The large leaves are at the lower edge of whatever is seen.
      front.position.y = 3.7 + Math.sin(DOWN) * away - (Math.cos(DOWN) * away - 11) * Math.tan(DOWN + (FIELD * Math.PI) / 360) - 1.8;
      uniforms.uRes.value.set(w, h);
      uniforms.uPx.value = (2 * half) / h;
      aim();
    },
    drag(dx, _, done) {
      view.want = inside(view.held - dx * pixel);
      if (done) view.held = view.want;
    },
    scroll(dx) {
      view.want = view.held = inside(view.want + dx * pixel);
    },
    update(t, moving) {
      const step = Math.min(0.1, Math.max(0, t - (was ?? t)));
      was = t;
      if (!moving) {
        view.at = view.want;
        view.walker = beside();
        uniforms.uGo.value = 1;
        stand();
        aim();
        return false;
      }
      const far = view.want - view.at;
      view.at = Math.abs(far) > 0.004 ? view.at + far * Math.min(1, step * 7) : view.want;
      const go = beside() - view.walker;
      const walks = Math.abs(go) > 0.03;
      if (walks) {
        view.walker += Math.sign(go) * Math.min(Math.abs(go), step * (2.6 + Math.abs(go) * 0.5));
        legs[0].rotation.x = Math.sin(t * 13) * 0.75;
        legs[1].rotation.x = -legs[0].rotation.x;
        walker.rotation.y = go > 0 ? -0.45 : Math.PI + 0.45;
      } else stand();
      for (const { head, y, i } of singing) {
        const beat = Math.sin(t * 3.4 + i * 1.7);
        head.position.y = y + beat * 0.012;
        head.rotation.z = -0.08 + beat * 0.05;
      }
      if (isLoud) {
        uniforms.uT.value = t;
        // It is hatched again and again, line by line.
        uniforms.uGo.value = Math.min(1, 0.35 + ((t + 3.4) % 7) / 5);
      }
      aim();
      return isLoud || walks || view.at !== view.want;
    },
  };
}
