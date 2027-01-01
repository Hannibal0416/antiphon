import { STYLES } from '@antiphon/shared/screen/comments';
import type { Picked, Shot } from '@antiphon/shared/screen/picked';
import { describe, madeBy, type Described, type Made } from './describe';
import { sourceOf, type SourceFrom } from './source';

/** The language of the developer tools, to a page that they may look into. */
export interface Tools {
  send(method: string, params?: object): Promise<any>;
  /** What the page says by itself. */
  hears(listener: (method: string, params: any) => void): void;
}

export interface PickerHost {
  /** Of the project. */
  folder: string;
  read: SourceFrom['read'];
  /** Whether the page at this address is the user's own, so that its scripts may say which component a part is, and where it is written. */
  isOwn(url: string): boolean;
  /** How the page is called, if its address isn't what the user should see. */
  name?(url: string): string | undefined;
  /** The HTML of a part and where it is in the page, for those who want the agent to know it. */
  wantsDetails?: boolean;
  picked(it: Picked): void;
  /** Looks for where a part is written, if the files of the project aren't on this computer. */
  find?(places: Made['places'], page: string, signal: AbortSignal): Promise<string | undefined>;
  /** Where the one with this id is written. */
  source(id: number, source: string): void;
  failed(): void;
  /** With the Escape key. */
  canceled(): void;
}

/** A page that never ends doesn't answer. */
const ANSWERS_MS = 4000;
/** The second click of two comes in this time. */
const SECOND_CLICK_MS = 600;
/** In one with more frames than this, nothing can be picked in the last ones. */
const MOST_FRAMES = 20;
const LOOK = {
  showInfo: true,
  showStyles: false,
  contentColor: { r: 255, g: 69, b: 41, a: 0.16 },
  paddingColor: { r: 255, g: 69, b: 41, a: 0.08 },
  borderColor: { r: 255, g: 69, b: 41, a: 0.9 },
};
/** For something without a place of its own, such as one with `display: contents`. */
const AROUND = 'function () { let el = this.parentElement; while (el && !el.getClientRects().length) el = el.parentElement; return el; }';

let lastId = 0;

/**
 * Lets the user pick a part of a page: it lights up under the pointer, and the click doesn't reach the page. The browser
 * itself draws that, so nothing is added to the page.
 */
export class Picker {
  /** Which start() this is. What comes from one before doesn't count any more. */
  private turn = 0;
  private isOn = false;
  private isBusy = false;

  constructor(
    private readonly tools: Tools,
    private readonly host: PickerHost,
  ) {
    tools.hears((method, params) => {
      if (!this.isOn || this.isBusy) return;
      if (method === 'Overlay.inspectNodeRequested') void this.pick(Number(params.backendNodeId));
      else if (method === 'Overlay.inspectModeCanceled') this.host.canceled();
      // Another page begins without it.
      else if (method === 'DOM.documentUpdated') this.light(true).catch(() => this.host.failed());
    });
  }

  get isPicking(): boolean {
    return this.isOn;
  }

  async start(): Promise<void> {
    this.turn++;
    this.isOn = true;
    this.isBusy = false;
    await this.ask('DOM.enable');
    await this.ask('Overlay.enable');
    await this.hold(false);
    await this.light(true);
  }

  /** Whatever the page answers, it hears the user again. */
  async stop(): Promise<void> {
    const turn = ++this.turn;
    this.isOn = false;
    await Promise.allSettled([this.hold(false), this.light(false)]);
    // It may have been started again meanwhile.
    if (turn === this.turn) await this.ask('Overlay.disable').catch(() => {});
  }

  /** The page as it is now, for a drawing. Nothing can be picked until the next start(). */
  async shoot(): Promise<Shot> {
    this.turn++;
    if (this.isOn) await this.light(false);
    this.isOn = false;
    const { frameTree } = await this.ask('Page.getFrameTree');
    const { executionContextId } = await this.ask('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'antiphon' });
    const [seen, { data }] = await Promise.all([this.seen(executionContextId), this.capture()]);
    return { page: this.nameOf(seen.url), view: { width: seen.width, height: seen.height }, place: placeOf(seen), title: seen.title, picture: String(data) };
  }

  private capture(): Promise<{ data: unknown }> {
    return this.ask('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
  }

  private nameOf(url: string): string {
    return this.host.name?.(url) ?? url.replace(/[?#].*$/s, '');
  }

  private async light(is: boolean): Promise<void> {
    await this.ask('Overlay.setInspectMode', { mode: is ? 'searchForNode' : 'none', highlightConfig: LOOK });
    if (!is) await this.ask('Overlay.hideHighlight');
  }

  /** The page hears no keys and no clicks. */
  private hold(is: boolean): Promise<unknown> {
    return this.ask('Input.setIgnoreInputEvents', { ignore: is });
  }

  /** It is picked once, and then nothing lights up until the next start(). */
  private async pick(backendNodeId: number): Promise<void> {
    this.isBusy = true;
    const { turn } = this;
    const isNow = () => turn === this.turn;
    try {
      // The second click of two would reach the page.
      await this.hold(true);
      await this.light(false);
      const made = this.made(backendNodeId);
      const it = await this.look(backendNodeId, made);
      if (!isNow()) return;
      this.host.picked(it);
      setTimeout(() => isNow() && void this.hold(false).catch(() => {}), SECOND_CLICK_MS);
      const { places } = await made;
      const signal = AbortSignal.timeout(ANSWERS_MS);
      const find = this.host.find ?? ((all, page) => sourceOf(all, { ...this.host, page }, signal));
      const source = places.length ? await find(places, it.page, signal).catch(() => undefined) : undefined;
      if (source) this.host.source(it.id, source);
    } catch {
      if (isNow()) this.host.failed();
    }
  }

  private async look(backendNodeId: number, made: Promise<Made>): Promise<Picked & { page: string }> {
    const world = await this.worldOf(backendNodeId);
    // At the same time, because a page can go on while the user looks at it.
    const [quad, seen, { data }, { tag, selector, text, styles, details }, { components, places }] = await Promise.all([
      this.quadOf(backendNodeId, world.objectId),
      this.seen(world.top),
      this.capture(),
      this.described(world.objectId),
      made,
    ]);
    const [xs, ys] = [quad.filter((_, i) => i % 2 === 0), quad.filter((_, i) => i % 2 === 1)];
    const [left, top] = [Math.max(0, Math.min(...xs)), Math.max(0, Math.min(...ys))];
    const [right, bottom] = [Math.min(seen.width, Math.max(...xs)), Math.min(seen.height, Math.max(...ys))];
    return {
      id: ++lastId,
      element: { tag, selector, page: this.nameOf(seen.url), ...(components.length && { components }), ...(Object.keys(styles).length && { styles }) },
      ...(details && { details }),
      ...(places.length && { isSought: true }),
      ...(text && { text }),
      name: components[0] ?? tag,
      box: { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) },
      view: { width: seen.width, height: seen.height },
      place: placeOf(seen),
      title: seen.title,
      picture: String(data),
      page: seen.url,
    };
  }

  /** The part of the page, in a world where the page can change nothing that we use. */
  private async worldOf(backendNodeId: number): Promise<{ objectId: string; top: number }> {
    const { frameTree } = await this.ask('Page.getFrameTree');
    const frames: string[] = [];
    const add = (tree: any) => {
      if (frames.length < MOST_FRAMES) frames.push(tree.frame.id);
      for (const child of tree.childFrames ?? []) add(child);
    };
    add(frameTree);
    let top: number | undefined;
    for (const frameId of frames) {
      const { executionContextId } = await this.ask('Page.createIsolatedWorld', { frameId, worldName: 'antiphon' });
      top ??= executionContextId;
      const found = await this.ask('DOM.resolveNode', { backendNodeId, executionContextId }).catch(() => undefined);
      if (found?.object?.objectId) return { objectId: found.object.objectId, top: top! };
    }
    throw new Error('it is gone');
  }

  /** Its corners. */
  private async quadOf(backendNodeId: number, objectId: string): Promise<number[]> {
    const boxOf = async (what: object) => numbers((await this.ask('DOM.getBoxModel', what)).model.border, 8);
    try {
      return await boxOf({ backendNodeId });
    } catch {
      const { result } = await this.ask('Runtime.callFunctionOn', { objectId, functionDeclaration: AROUND });
      return boxOf({ objectId: result.objectId });
    }
  }

  private async seen(contextId: number): Promise<{ width: number; height: number; x: number; y: number; url: string; title: string }> {
    const expression = '[innerWidth, innerHeight, scrollX, scrollY, location.href.slice(0, 2000), document.title.slice(0, 200)]';
    const { result } = await this.ask('Runtime.evaluate', { contextId, expression, returnByValue: true });
    const [width, height, x, y] = numbers(result.value?.slice(0, 4), 4);
    if (width < 1 || height < 1) throw new Error('nothing of the page is seen');
    return { width, height, x, y, url: String(result.value[4]), title: String(result.value[5]) };
  }

  private async described(objectId: string): Promise<Described> {
    const { result, exceptionDetails } = await this.ask('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: describe.toString(),
      arguments: [{ value: STYLES }, { value: !!this.host.wantsDetails }],
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error('the page can’t say what this is');
    return result.value as Described;
  }

  /** Without an answer, it is a part of a page like any other. */
  private async made(backendNodeId: number): Promise<Made> {
    const nothing = { components: [], places: [] };
    try {
      const { frameTree } = await this.ask('Page.getFrameTree');
      if (!this.host.isOwn(String(frameTree.frame.url))) return nothing;
      const { object } = await this.ask('DOM.resolveNode', { backendNodeId });
      const { result } = await this.ask('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: madeBy.toString(), returnByValue: true });
      return checked(result.value);
    } catch {
      return nothing;
    }
  }

  private ask(method: string, params: object = {}): Promise<any> {
    let late: NodeJS.Timeout | undefined;
    const answer = this.tools.send(method, params);
    return Promise.race([answer, new Promise((_, no) => (late = setTimeout(no, ANSWERS_MS, new Error('it doesn’t answer'))))]).finally(() => clearTimeout(late));
  }
}

const placeOf = (seen: { url: string; x: number; y: number; width: number; height: number }) => JSON.stringify([seen.url, seen.x, seen.y, seen.width, seen.height]);

function numbers(x: unknown, n: number): number[] {
  if (!Array.isArray(x) || x.length !== n || !x.every(Number.isFinite)) throw new Error('the page says nothing about its size');
  return x as number[];
}

/** The scripts of the page may have changed what our function uses there, so it can say anything. */
function checked(x: any): Made {
  const list = (value: unknown) => (Array.isArray(value) ? value.slice(0, 12) : []);
  const count = (value: unknown) => (Number.isInteger(value) && (value as number) > 0 ? (value as number) : undefined);
  return {
    components: list(x?.components).filter((name) => typeof name === 'string' && /^[A-Z][\w$.]{2,79}$/.test(name)),
    places: list(x?.places).flatMap((p): Made['places'] =>
      typeof p?.stack === 'string' ? [{ stack: p.stack.slice(0, 4000) }] : typeof p?.file === 'string' ? [{ file: p.file.slice(0, 1000), line: count(p.line), column: count(p.column) }] : [],
    ),
  };
}
