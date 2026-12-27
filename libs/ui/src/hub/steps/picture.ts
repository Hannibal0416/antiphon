import { make } from '../../elements';
import { lookOf } from '../looks';
import type { Shown } from '../looks/look';
import { call } from '../rpc';
import { showFlat } from './flat';
import type { StepsModel } from './model';

/** Undefined until the first picture is shown. */
let look: string | undefined;
const pictures = new Set<StepsPicture>();

export function lookMayHaveChanged(): void {
  if (look !== undefined) void loadLook();
}

/** Reads which look the user chose. What is on the page changes at once. */
async function loadLook(): Promise<void> {
  const before = (look ??= '');
  const chosen = await call('preferences.read').then(
    (p) => p.look,
    () => before,
  );
  if (chosen === look) return;
  look = chosen;
  for (const p of pictures) p.lookChanged();
}

/** The steps of a workflow or a run, in the chosen look. It stays in the page when that is drawn again. */
export class StepsPicture {
  private readonly el = make('div', 'stepsPicture');
  private model: StepsModel | undefined;
  private shown: Shown<StepsModel> | undefined;
  private open: (key: string) => void = () => {};

  constructor() {
    pictures.add(this);
  }

  /** `open` gets the key of what was clicked. */
  show(model: StepsModel, open: (key: string) => void): HTMLElement {
    if (look === undefined) void loadLook();
    this.model = model;
    this.open = open;
    if (this.shown) this.shown.update(model);
    else this.shown = (lookOf(look ?? '').steps ?? showFlat)(this.el, model, (key) => this.open(key));
    return this.el;
  }

  /** Its page is left, so nothing of it may go on. It comes back with `show`. */
  close(): void {
    this.shown?.close();
    this.shown = undefined;
  }

  lookChanged(): void {
    if (!this.shown || !this.model) return;
    this.close();
    this.show(this.model, this.open);
  }
}
