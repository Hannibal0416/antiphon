import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { toolEnv } from '../config';
import type { LiveRun, LiveWindow } from '../live/registry';
import { span } from '@antiphon/shared/runs/status';

/** What the picture is made of, so that everything but the drawing itself can be tested anywhere. */
export type Shape =
  | { kind: 'box'; x: number; y: number; w: number; h: number; round: number; fill: string }
  /** `y` is the top of the line. Cut with "…" at `w`. `right`: it ends at `x + w`. */
  | { kind: 'text'; x: number; y: number; w: number; size: number; bold?: boolean; fill: string; text: string; right?: boolean };
export interface Drawing {
  width: number;
  height: number;
  shapes: Shape[];
}

interface Shown extends LiveRun {
  project: string;
}

const STATES: Record<string, { word: string; color: string }> = {
  working: { word: 'working', color: '#4da3ff' },
  waiting: { word: 'waits for you', color: '#e2b340' },
  queued: { word: 'in line', color: '#8b8b8b' },
};
const ORDER = ['waiting', 'working', 'queued'];
/** More would be too small to read on a phone. */
const MAX_CARDS = 8;
const [WIDTH, PAD, CARD, GAP] = [720, 24, 134, 12];
const [BACK, FRONT, LINE, WHITE, DIM, GREEN] = ['#1b1b1c', '#262628', '#3c3c3f', '#f2f2f2', '#a0a0a5', '#3fb950'];

/** The workflows of all windows that work, wait or are in line. A run that two windows know counts once. */
export function runsNow(windows: LiveWindow[]): Shown[] {
  const all = windows.flatMap((w) => w.runs.map((r) => ({ ...r, project: w.project || 'no folder' }))).filter((r) => r.state in STATES);
  const once = all.filter((r, i) => all.findIndex((x) => x.id === r.id) === i);
  return once.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || (a.started ?? 0) - (b.started ?? 0));
}

/** Such as "1 waits for you, 2 working, 1 in line". */
export function statusLine(runs: Shown[]): string {
  if (!runs.length) return 'No workflow works or waits now.';
  const count = (state: string) => runs.filter((r) => r.state === state).length;
  const waits = count('waiting');
  return [waits && `${waits} ${waits === 1 ? 'waits' : 'wait'} for you`, count('working') && `${count('working')} working`, count('queued') && `${count('queued')} in line`].filter(Boolean).join(', ');
}

export function drawStatus(runs: Shown[], mac: string, now: number): Drawing {
  const shown = runs.slice(0, MAX_CARDS);
  const more = runs.length - shown.length;
  const inner = WIDTH - 2 * PAD;
  const shapes: Shape[] = [
    { kind: 'text', x: PAD, y: 22, w: 360, size: 22, bold: true, fill: WHITE, text: `${runs.length} workflow${runs.length === 1 ? '' : 's'}` },
    { kind: 'text', x: WIDTH - PAD - 300, y: 27, w: 300, size: 15, fill: DIM, text: `${mac} · ${new Date(now).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`, right: true },
  ];
  shown.forEach((r, i) => {
    const y = 68 + i * (CARD + GAP);
    const [x, w] = [PAD + 18, inner - 36];
    const { word, color } = STATES[r.state];
    shapes.push(
      { kind: 'box', x: PAD, y, w: inner, h: CARD, round: 10, fill: FRONT },
      { kind: 'text', x, y: y + 14, w: w - 170, size: 17, bold: true, fill: WHITE, text: `${r.workflow} · ${r.project}` },
      { kind: 'text', x: x + w - 150, y: y + 16, w: 150, size: 15, fill: color, text: `● ${word}`, right: true },
      { kind: 'text', x, y: y + 42, w, size: 16, fill: '#d6d6d6', text: r.title.replace(/\s+/g, ' ') },
    );
    const steps = r.steps?.length ? r.steps : [''];
    const at = r.state === 'queued' ? -1 : (r.at ?? -1);
    const bar = (w - 6 * (steps.length - 1)) / steps.length;
    steps.forEach((_, k) => shapes.push({ kind: 'box', x: x + k * (bar + 6), y: y + 76, w: bar, h: 8, round: 4, fill: k < at ? GREEN : k === at ? color : LINE }));
    shapes.push({ kind: 'text', x, y: y + 98, w, size: 14, fill: DIM, text: about(r, at, steps, now) });
  });
  if (more > 0) shapes.push({ kind: 'text', x: PAD, y: 68 + shown.length * (CARD + GAP) + 2, w: inner, size: 15, fill: DIM, text: `and ${more} more` });
  return {
    width: WIDTH,
    height: 68 + shown.length * (CARD + GAP) - GAP + PAD + (more > 0 ? 34 : 0),
    shapes: [{ kind: 'box', x: 0, y: 0, w: WIDTH, h: 68 + shown.length * (CARD + GAP) - GAP + PAD + (more > 0 ? 34 : 0), round: 0, fill: BACK }, ...shapes],
  };
}

/** Such as "Step 2 of 3: Build · developer works · started 12 min ago". */
function about(r: Shown, at: number, steps: string[], now: number): string {
  const ago = (t: number | undefined) => t !== undefined && `${span(now - t)}`;
  if (r.state === 'queued') return [r.started && `In line for ${ago(r.started)}`, steps[0] && `${steps.length} steps`].filter(Boolean).join(' · ');
  const step = at >= 0 && steps[at] !== undefined ? `Step ${at + 1} of ${steps.length}${steps[at] ? `: ${steps[at]}` : ''}` : 'Before the first step';
  const who = r.state === 'waiting' ? r.updated && `waits for ${ago(r.updated)}` : r.working?.length ? `${r.working.join(', ')} work${r.working.length === 1 ? 's' : ''}` : undefined;
  return [step, who, r.started && `started ${ago(r.started)} ago`].filter(Boolean).join(' · ');
}

/**
 * Draws the shapes into a JPEG with AppKit, at twice the size for sharp text. It needs no permission and no window, so it
 * also works while the Mac is locked. The arguments are the file with the drawing, and where the picture goes.
 */
const DRAW = `
ObjC.import('AppKit');
function color(hex) {
  const n = parseInt(hex.slice(1), 16);
  return $.NSColor.colorWithCalibratedRedGreenBlueAlpha((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1);
}
function run(argv) {
  const d = JSON.parse(ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null)));
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, d.width * 2, d.height * 2, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);
  rep.setSize($.NSMakeSize(d.width, d.height));
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
  for (const s of d.shapes) {
    // AppKit counts y upwards from the bottom.
    if (s.kind === 'box') {
      color(s.fill).setFill;
      $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(s.x, d.height - s.y - s.h, s.w, s.h), s.round, s.round).fill;
      continue;
    }
    const style = $.NSMutableParagraphStyle.alloc.init;
    style.setLineBreakMode(4); // cut at the end
    const look = $.NSMutableDictionary.alloc.init;
    look.setObjectForKey(s.bold ? $.NSFont.boldSystemFontOfSize(s.size) : $.NSFont.systemFontOfSize(s.size), $.NSFontAttributeName);
    look.setObjectForKey(color(s.fill), $.NSForegroundColorAttributeName);
    look.setObjectForKey(style, $.NSParagraphStyleAttributeName);
    const text = $(s.text);
    const size = text.sizeWithAttributes(look);
    const w = Math.min(s.w, Math.ceil(size.width) + 1), h = Math.ceil(size.height);
    text.drawInRectWithAttributes($.NSMakeRect(s.right ? s.x + s.w - w : s.x, d.height - s.y - h, w, h), look);
  }
  $.NSGraphicsContext.restoreGraphicsState;
  const jpeg = rep.representationUsingTypeProperties(3, $.NSDictionary.dictionary);
  if (!jpeg.writeToFileAtomically(argv[1], true)) throw new Error('the picture could not be written');
}`;

/** The file of the picture, which the caller deletes. */
export async function makePicture(d: Drawing): Promise<string> {
  const base = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-status-')), 'status');
  fs.writeFileSync(`${base}.json`, JSON.stringify(d), { mode: 0o600 });
  await new Promise<void>((resolve, reject) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', DRAW, `${base}.json`, `${base}.jpg`], { env: toolEnv(), timeout: 20_000 }, (err, _out, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(),
    );
  }).finally(() => fs.rmSync(`${base}.json`, { force: true }));
  if (!fs.existsSync(`${base}.jpg`)) throw new Error('macOS made no picture');
  return `${base}.jpg`;
}

/** For /status. Without a picture the words still go out. */
export async function statusNow(windows: LiveWindow[], mac: string, problem: (text: string) => void, make = makePicture): Promise<{ text: string; picture?: string }> {
  const runs = runsNow(windows);
  const text = statusLine(runs);
  if (!runs.length) return { text };
  try {
    return { text, picture: await make(drawStatus(runs, mac, Date.now())) };
  } catch (err) {
    problem(`The picture of /status: ${(err as Error).message}`);
    const lines = runs.slice(0, 2 * MAX_CARDS).map((r) => `- ${r.workflow} · ${r.project}: ${r.title} (${STATES[r.state].word})`);
    return { text: `${text}\n${lines.join('\n')}` };
  }
}
