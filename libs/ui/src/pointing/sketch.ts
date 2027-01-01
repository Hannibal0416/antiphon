import type { Shape, Shot } from '@antiphon/shared/screen/picked';
import { draw } from '../svg';
import { begun, drawnTo, isDrawn, LINE, pathOf } from './drawing';
import type { Box, Size } from './rules';

/** One path for the light edge, so that it is seen on red too, and one for the line. */
function paths(shape: Shape): SVGElement[] {
  const d = pathOf(shape);
  return [draw('path', { d, class: 'edge', 'stroke-width': LINE + 3 }), draw('path', { d, class: 'line', 'stroke-width': LINE })];
}

/** What was drawn, over a picture of the page. */
export function drawing(shapes: Shape[], view: Size): SVGSVGElement {
  const all = draw('svg', { class: 'sketch', viewBox: `0 0 ${view.width} ${view.height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  all.append(...shapes.flatMap(paths));
  return all;
}

export function placeDrawing(el: SVGSVGElement, at: Box): void {
  Object.assign(el.style, { left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px` });
}

/** Where the user draws. */
export class Sketch {
  readonly element: SVGSVGElement;
  tool: Shape['tool'] = 'pen';
  shapes: Shape[] = [];
  /** While the pointer is down. */
  private now: Shape | undefined;

  constructor(
    readonly shot: Shot,
    private readonly changed: () => void,
  ) {
    this.element = drawing([], shot.view);
    this.element.classList.add('open');
    this.element.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.now) return;
      this.now = begun(this.tool, this.at(e));
      this.element.setPointerCapture(e.pointerId);
    });
    this.element.addEventListener('pointermove', (e) => {
      if (!this.now) return;
      this.now = drawnTo(this.now, this.at(e));
      this.draw();
    });
    this.element.addEventListener('pointerup', (e) => {
      if (this.now) this.end(drawnTo(this.now, this.at(e)));
    });
    this.element.addEventListener('pointercancel', () => this.end());
  }

  undo(): void {
    this.shapes = this.shapes.slice(0, -1);
    this.draw();
    this.changed();
  }

  private end(shape?: Shape): void {
    this.now = undefined;
    if (shape && isDrawn(shape)) this.shapes = [...this.shapes, shape];
    this.draw();
    this.changed();
  }

  private draw(): void {
    this.element.replaceChildren(...[...this.shapes, ...(this.now ? [this.now] : [])].flatMap(paths));
  }

  /** In the pixels of the page, and inside of it. */
  private at(e: PointerEvent): [number, number] {
    const r = this.element.getBoundingClientRect();
    const { width, height } = this.shot.view;
    const within = (n: number, size: number, all: number) => Math.max(0, Math.min(all, size ? (n * all) / size : n));
    return [within(e.clientX - r.left, r.width, width), within(e.clientY - r.top, r.height, height)];
  }
}
