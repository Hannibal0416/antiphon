import {
  BoxGeometry,
  CircleGeometry,
  Color,
  Euler,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  Quaternion,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from 'three';
import { cast, type Doing, lines } from '../../../choirs/cast';
import { type OnStage, SAYS } from '../../../choirs/home';
import { at, bodyOf, type Colors, flat, HEAD, headOf, Kit, NECK, plate, type Rgb, TURN, v, yourself } from './people';
import type { Play, View } from './stage';

// Two choirs in 3D: the same stairs, singers and seam as in the drawing.

/** The color of what a singer does. */
const TONE = { you: 'acc', live: 'live', done: 'cream' };
/** How many rings each voice has. */
const RINGS = 6;
/** The left edge of the words, and how far the ground goes. */
const LEFT = -3.92;
const FAR = 16;
/** The seam leans, as in the drawing. */
const seamX = (y: number) => -0.165 * y;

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

/** The scene of the look "Two choirs". Without `from`, it begins a little to the side, and comes to the middle. */
export function choirs(chats: OnStage[], colors: Colors, isDark: boolean, font: string, from?: View): Play {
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
      const all = lines(chat.title, (line) => g.measureText(line).width <= room * 100 - (two ? 20 : 2), two ? 2 : 3);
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

  // The camera swings around the seam.
  const middle = v(-1.24, 2.95, -s.deep * (s.rows - 1) * 0.35);
  const view = from ?? { now: { yaw: 0.24, tip: 0.13 }, want: { yaw: 0.03, tip: 0.13 }, held: { yaw: 0.03, tip: 0.13 } };
  const { now, want, held } = view;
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
    view,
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
