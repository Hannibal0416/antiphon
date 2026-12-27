import {
  BoxGeometry,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  QuadraticBezierCurve3,
  Scene,
  ShadowMaterial,
  SphereGeometry,
  TubeGeometry,
  Vector3,
  WebGLRenderer,
} from 'three';
import { button, make } from '../../../elements';
import { watchRoom } from '../../../room';
import type { Road } from '../../../road/stops';
import { nothingMoves } from '../../../motion';
import { choirs } from './choirs';
import { colorsOf } from './people';
import { road, type Way } from './road';
import type { Item, Picture, Scene as Scene3d } from './look';
import { stage, type View } from './stage';

/** Pixels of the flat map for one unit here. */
const SCALE = 90;
const TURN = 0.9;
const COLORS: Record<string, number> = { off: 0x9db2ff, next: 0x9db2ff, you: 0xff7a52, done: 0x5fd38a, failed: 0xf85149, stopped: 0xc5d1ff };

interface Block {
  mesh: Mesh;
  height: number;
  y: number;
  live: boolean;
  tag: HTMLElement;
  at: number;
}

/** The two roads. */
const roadOf =
  (kind: Road): Scene3d['walk'] =>
  (host, first, open) => {
    const make = ({ chats }: typeof first) => {
      const own = getComputedStyle(host);
      return (from?: Way) => road(chats, colorsOf(host), own.getPropertyValue('--display').trim() || own.fontFamily || 'sans-serif', kind, from);
    };
    const { next, close } = stage(host, make(first), open);
    return { update: (now) => next(make(now)), close };
  };

window.antiphonMap3d = {
  walk: roadOf('walk'),
  ink: roadOf('ink'),
  choirs(host, first, open) {
    const make =
      ({ chats, isDark }: typeof first) =>
      (from?: View) =>
        choirs(chats, colorsOf(host), isDark, getComputedStyle(host).getPropertyValue('--c-font') || 'sans-serif', from);
    const { next, close } = stage(host, make(first), open);
    return { update: (now) => next(make(now)), close };
  },
  show(host, first, open) {
    const el = make('div', 'look3d');
    const renderer = new WebGLRenderer({ antialias: true, alpha: true });
    host.append(el);
    el.append(renderer.domElement);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    const scene = new Scene();
    const camera = new PerspectiveCamera(30, 1, 0.1, 200);
    const sun = new DirectionalLight(0xffffff, 2.4);
    sun.position.set(-6, 14, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14 });
    const floor = new Mesh(new PlaneGeometry(200, 200), new ShadowMaterial({ opacity: 0.25 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    const world = new Group();
    scene.add(new HemisphereLight(0xffffff, 0x4466ff, 2), sun, floor, world);

    let picture = first;
    let blocks: Block[] = [];
    let balls: { mesh: Mesh; path: QuadraticBezierCurve3; at: number }[] = [];
    let [width, height, angle, frame] = [0, 0, -0.18, 0];
    let closed = false;

    const free = () => {
      world.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        o.geometry.dispose();
        (o.material as MeshStandardMaterial).dispose();
      });
      world.clear();
    };

    function build(): void {
      const focused = el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
      free();
      el.querySelectorAll('.tag').forEach((t) => t.remove());
      const flat = picture.place(width);
      height = flat.view;
      el.classList.toggle('narrow', flat.narrow);
      el.classList.toggle('steps', !!flat.sign);
      if (flat.sign) el.style.setProperty('--sign', `${Math.round(flat.sign)}px`);
      const at = new Map([...flat.at].map(([id, p]) => [id, new Vector3(((p.x - flat.width / 2) / SCALE) * 1.35, 0.3, ((p.y - flat.height / 2) / SCALE) * 1.9)]));
      const mesh = (geometry: BoxGeometry | TubeGeometry | SphereGeometry, color: number) => {
        const m = new Mesh(geometry, new MeshStandardMaterial({ color: new Color(color), roughness: 0.55 }));
        m.castShadow = true;
        world.add(m);
        return m;
      };
      balls = [];
      for (const e of picture.edges) {
        const [a, b] = [at.get(e.from)!, at.get(e.to)!];
        const middle = a.clone().lerp(b, 0.5).setY(1.1);
        const path = new QuadraticBezierCurve3(a, middle, b);
        mesh(new TubeGeometry(path, 30, e.live ? 0.045 : 0.025, 8), e.live ? 0xffffff : e.done ? COLORS.done : 0x8ea6ff);
        if (e.live) balls.push(...[0, 0.5].map((k) => ({ mesh: mesh(new SphereGeometry(0.11, 16, 12), 0xff7a52), path, at: k })));
      }
      blocks = picture.nodes.map((n, i) => {
        const tall = n.state === 'live' ? 0.7 : n.state === 'off' || n.state === 'next' ? 0.25 : 0.5;
        const m = mesh(new BoxGeometry(1.3, tall, 0.85), COLORS[n.state] ?? 0xffffff);
        m.receiveShadow = true;
        m.position.copy(at.get(n.id)!);
        return { mesh: m, height: tall, y: tall / 2 + 0.05, live: n.state === 'live', tag: tag(n), at: i };
      });
      if (focused) el.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
      renderer.setSize(width, height);
      camera.aspect = width / height;
      aim();
    }

    function tag(n: Item): HTMLElement {
      const cls = `tag ${n.state}`;
      const b = n.opens === false ? make('div', cls) : button('', cls, () => open(n.id));
      b.dataset.key = n.id;
      b.title = [`${n.name}: ${n.about}`, n.more].filter(Boolean).join('\n');
      b.append(make('strong', '', n.name), make('span', '', n.about));
      el.append(b);
      return b;
    }

    /** As near as possible with everything in sight, also when it is turned. */
    function aim(): void {
      const direction = new Vector3(0, 1, 0.62).normalize();
      const corners = blocks.flatMap(({ mesh: m }) => [-1, 1].flatMap((x) => [-1, 1].map((z) => new Vector3(m.position.x + x, 0.4, m.position.z + z * 0.8))));
      let far = 8;
      for (; far < 90; far += 0.5) {
        camera.position.copy(direction).multiplyScalar(far);
        camera.lookAt(0, 0, 0);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
        const fits = corners.every((c) => {
          const p = c
            .clone()
            .applyAxisAngle(new Vector3(0, 1, 0), angle)
            .project(camera);
          return Math.abs(p.x) < 0.94 && p.y < 0.84 && p.y > -0.96;
        });
        if (fits) break;
      }
    }

    const point = new Vector3();
    function paint(ms: number): void {
      const t = nothingMoves() ? 0 : ms / 1000;
      world.rotation.y = angle;
      for (const b of blocks) b.mesh.position.y = b.y + (b.live ? Math.sin(t * 1.8 + b.at) * 0.05 : 0);
      for (const b of balls) b.mesh.position.copy(b.path.getPoint((t * 0.35 + b.at + 0.25) % 1));
      renderer.render(scene, camera);
      for (const { mesh, height: tall, tag: label } of blocks) {
        mesh.localToWorld(point.set(0, tall / 2, 0)).project(camera);
        const [w, h] = [label.offsetWidth, label.offsetHeight];
        const x = Math.max(4, Math.min(width - w - 4, ((point.x + 1) / 2) * width - w / 2));
        const y = Math.max(4, Math.min(height - h - 4, ((1 - point.y) / 2) * height - h * 0.7));
        label.style.transform = `translate(${x}px, ${y}px)`;
        label.style.zIndex = String(Math.round((1 - point.z) * 1e5));
      }
    }

    function loop(ms: number): void {
      frame = 0;
      if (closed) return;
      paint(ms);
      // Nothing works, so nothing has to move, and the graphics chip can rest.
      if (balls.length && !nothingMoves() && el.isConnected) kick();
    }
    const kick = () => (frame ||= requestAnimationFrame(loop));

    const resize = () => {
      if (closed || !host.clientWidth || host.clientWidth === width) return;
      width = host.clientWidth;
      build();
      kick();
    };

    let from: { x: number; angle: number } | undefined;
    const canvas = renderer.domElement;
    canvas.addEventListener('pointerdown', (e) => {
      from = { x: e.clientX, angle };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!from) return;
      angle = Math.max(-TURN, Math.min(TURN, from.angle + (e.clientX - from.x) * 0.006));
      aim();
      kick();
    });
    for (const end of ['pointerup', 'pointercancel']) canvas.addEventListener(end, () => (from = undefined));

    const leave = watchRoom(host, () => requestAnimationFrame(resize));
    resize();
    return {
      update(now: Picture) {
        picture = now;
        if (!width) return;
        build();
        kick();
      },
      close() {
        closed = true;
        leave();
        cancelAnimationFrame(frame);
        free();
        floor.geometry.dispose();
        floor.material.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
        el.remove();
      },
    };
  },
};
