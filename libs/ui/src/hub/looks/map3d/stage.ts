import { type Material, type Mesh, type Object3D, type PerspectiveCamera, Raycaster, type Scene, type Texture, Vector2, WebGLRenderer } from 'three';
import { nothingMoves } from '../../../motion';
import { watchRoom } from '../../../room';

/** After so many milliseconds without the user, the graphics chip rests. */
const REST_AFTER = 9000;
/** Two pictures are at least so many milliseconds apart. */
const APART = 30;

interface Side {
  yaw: number;
  tip: number;
}
export interface View {
  now: Side;
  /** It is on the way there. */
  want: Side;
  /** Where it was when the user let go of it. */
  held: Side;
}

/** A scene that the user can turn or move along, and whose parts open something. */
export interface Play<V = View> {
  scene: Scene;
  camera: PerspectiveCamera;
  /** What a press can hit. userData.i is the number that opens. */
  hits: Object3D[];
  size(width: number, height: number): void;
  /** How far the pointer went since the press. `done`: it was let go. */
  drag(dx: number, dy: number, done: boolean): void;
  /** Two fingers went sideways. Without this, that does nothing. */
  scroll?(dx: number): void;
  /** From where it is seen. The next one goes on there. */
  view: V;
  /** At a time in seconds, or as it rests. Gives back whether something still moves. */
  update(seconds: number, moving: boolean): boolean;
}

/** Shows a scene over what the host holds. It is drawn only while something moves, and rests after a while. */
export function stage<V = View>(host: HTMLElement, make: (from?: V) => Play<V>, open: (i: number) => void, renderer = new WebGLRenderer({ antialias: true })) {
  let play = make();
  const canvas = renderer.domElement;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  // The drawing below says the same, and its singers can be reached with the keyboard.
  canvas.setAttribute('aria-hidden', 'true');
  let frame = 0;
  let ended = false;
  let last = 0;
  const began = performance.now();
  let woke = began;
  /** The scene before this one. It goes after the first picture of the new one, which uses the same programs on the graphics chip. */
  let before: Scene | undefined;
  let pressed: { x: number; y: number } | undefined;

  const paint = (now: number) => {
    frame = 0;
    if (ended) return;
    const may = !nothingMoves() && !document.hidden && now - woke < REST_AFTER;
    if (may && now - last < APART) return void (frame = requestAnimationFrame(paint));
    last = now;
    const more = play.update((now - began) / 1000, may);
    renderer.render(play.scene, play.camera);
    freeBefore();
    if (may && more) frame = requestAnimationFrame(paint);
  };
  const draw = () => (frame ||= requestAnimationFrame(paint));
  const wake = () => {
    woke = performance.now();
    draw();
  };
  const sized = () => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    fit();
    draw();
  };
  const fit = () => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    play.camera.aspect = w / h;
    play.size(w, h);
    play.camera.updateProjectionMatrix();
  };
  /** Its words are drawn again once their font is there. */
  const read = () => void document.fonts.ready.then(draw);
  const seen = () => document.hidden || wake();

  const free = (scene: Scene) =>
    scene.traverse((part) => {
      const { geometry, material } = part as Partial<Mesh>;
      geometry?.dispose();
      for (const m of [material ?? []].flat() as (Material & { map?: Texture | null })[]) {
        m.map?.dispose();
        m.dispose();
      }
    });

  const freeBefore = () => {
    if (before) free(before);
    before = undefined;
  };

  const end = () => {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(frame);
    leave();
    document.removeEventListener('visibilitychange', seen);
    freeBefore();
    free(play.scene);
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  };

  canvas.addEventListener('pointerdown', (e) => {
    pressed = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!pressed) return;
    play.drag(e.clientX - pressed.x, e.clientY - pressed.y, false);
    wake();
  });
  canvas.addEventListener('pointercancel', () => (pressed = undefined));
  canvas.addEventListener('pointerup', (e) => {
    if (!pressed) return;
    const [dx, dy] = [e.clientX - pressed.x, e.clientY - pressed.y];
    pressed = undefined;
    play.drag(dx, dy, true);
    wake();
    if (Math.hypot(dx, dy) > 5) return;
    const at = canvas.getBoundingClientRect();
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(((e.clientX - at.left) / at.width) * 2 - 1, 1 - ((e.clientY - at.top) / at.height) * 2), play.camera);
    const hit = ray.intersectObjects(play.hits, true)[0];
    if (hit) open(hit.object.userData.i as number);
  });
  canvas.addEventListener('wheel', (e) => {
    // Up and down moves the page.
    if (!play.scroll || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    play.scroll(e.deltaX);
    wake();
  });
  // The drawing below shows again.
  canvas.addEventListener('webglcontextlost', end);
  document.addEventListener('visibilitychange', seen);
  host.append(canvas);
  // It goes on when the user comes back to it.
  const leave = watchRoom(host, sized, wake);
  read();
  return {
    /** Another scene in place of this one, seen from the same side. It doesn't wake what rests. */
    next(make: (from?: V) => Play<V>) {
      if (ended) return;
      const { scene, view } = play;
      freeBefore();
      before = scene;
      play = make(view);
      fit();
      draw();
      read();
    },
    close: end,
  };
}
