// Makes the colors of the styles "Two choirs", "Choir walk" and "Ink walk" from a few for each pair, one for the night and one for the day, and
// refuses a text that would be hard to read. "node scripts/colorPairs.mjs" writes them; with "--check" it only says whether the files are as it
// would write them.
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
/** All pairs, for the desktop app. */
const FOR_APP = 'apps/desktop/styles/choirs-colors.css';
/** Black and paper, for that look of Home where the page has the colors of VS Code. */
const FOR_LOOK = 'libs/ui/src/choirs/paper.css';
/** The ink and the paper of the two walks, for the desktop app. */
const FOR_WALKS = 'apps/desktop/styles/walk-colors.css';

/** night: lightness, chroma and hue. waits and works: the chats that do. ink and dusk: the hues of the text, and of the day side in the dark. */
const PAIRS = {
  paper: { night: [0.23, 0.006, 280], day: '#f3ecdc', waits: '#ff7352', works: '#c9e2d2', hill: '#e6d9bd', ink: 280, dusk: 60, accent: '#ff7352', plain: true },
  sun: { night: [0.285, 0.05, 220], day: '#ffcb2e', waits: '#ff7fa8', works: '#6fe0bd', hill: '#ffa24d', ink: 285, dusk: 300 },
  coral: { night: [0.285, 0.075, 262], day: '#ff9270', waits: '#ffd24a', works: '#8be4ea', hill: '#ffb48a', ink: 270, dusk: 335 },
  rose: { night: [0.285, 0.05, 158], day: '#ffb3cb', waits: '#ff9a4d', works: '#a9e88c', hill: '#ff8fb0', ink: 160, dusk: 350 },
  mint: { night: [0.28, 0.085, 325], day: '#8fe6c4', waits: '#ff93b8', works: '#dcbcff', hill: '#c9f2a8', ink: 320, dusk: 180 },
  sky: { night: [0.275, 0.045, 45], day: '#97d6fb', waits: '#ffb850', works: '#f3d9a8', hill: '#bfe9f2', ink: 40, dusk: 245 },
  peach: { night: [0.275, 0.085, 12], day: '#ffc08f', waits: '#ff8296', works: '#a6e3d2', hill: '#ffd9a0', ink: 10, dusk: 45 },
  lime: { night: [0.285, 0.12, 280], day: '#d5f04f', waits: '#ff92ca', works: '#9ad2ff', hill: '#a8e07a', ink: 282, dusk: 130 },
};

// ------------------------------------------------------------------ colors

const linear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const hexOf = (c) => `#${c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')}`; // prettier-ignore

/** From OKLCH, where the same lightness looks as light in every hue. */
function toLinear(L, C, h) {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
/** The nearest that a screen can show. */
function color(L, C, h) {
  let c = C;
  while (c > 0 && toLinear(L, c, h).some((v) => v < -0.0005 || v > 1.0005)) c -= 0.004;
  return hexOf(toLinear(L, Math.max(0, c), h).map((v) => gamma(Math.max(0, v))));
}
function hueOf(hex) {
  const [r, g, b] = rgb(hex).map(linear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return ((Math.atan2(0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s) * 180) / Math.PI + 360) % 360;
}
/** A ground with a color over it that lets it through, such as "#ff735238". */
const under = (ground, above) => mix(ground, above.slice(0, 7), parseInt(above.slice(7), 16) / 255);
const mix = (a, b, part) => hexOf(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * part));
const light = (hex) => {
  const [r, g, b] = rgb(hex).map(linear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function contrast(a, b) {
  const [low, high] = [light(a), light(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}
/** As dark or as light as it takes to be read on another color. */
function readable(L, C, h, on, need, step) {
  let c = color(L, C, h);
  while (contrast(c, on) < need && L > 0.05 && L < 0.99) c = color((L += step), C, h);
  return c;
}

// ------------------------------------------------------------------- a pair

const WHITE = '#ffffff';

/** The colors of the page for the light. Those that begin with "c-" are for the drawings and the two sides. */
function forLight({ night: [nl, nc, nh], day, waits, works, hill, ink: inkHue, accent = day, plain }) {
  const night = (by, k = 1) => color(nl + by, nc * k, nh);
  const ink = color(0.23, Math.min(0.07, nc), inkHue);
  const soft = Math.min(0.012, nc / 5);
  const box = color(0.965, soft * 0.8, nh);
  const hover = color(0.94, soft * 1.2, nh);
  const waiting = readable(0.5, 0.17, hueOf(waits), box, 5.5, -0.01);
  return {
    fg: ink, dim: readable(0.5, 0.04, inkHue, box, 5.5, -0.01), bg: WHITE, side: night(0), box, line: color(0.89, soft, nh), hover, active: day, activeFg: ink,
    btn: color(0.32, Math.min(0.13, nc * 1.6), inkHue), btnFg: WHITE, btnHover: color(0.42, Math.min(0.15, nc * 1.7), inkHue), sec: WHITE, secFg: ink, secHover: hover,
    input: WHITE, inputLine: ink, ph: readable(0.52, 0.04, inkHue, WHITE, 5, -0.01), focus: plain ? '#c2391b' : color(0.5, 0.2, inkHue), badge: waits, badgeFg: ink,
    code: color(0.92, soft * 1.5, nh), link: readable(0.45, 0.16, plain ? 32 : inkHue, box, 6, -0.01), menu: WHITE, menuLine: ink,
    ok: '#0b6b52', blue: readable(0.47, 0.1, hueOf(works), box, 5.5, -0.01), orange: waiting, red: '#b3261e', purple: readable(0.45, 0.16, inkHue, box, 6, -0.01), warn: '#7a5600',
    add: `${works}55`, del: `${waits}4d`, plus: '#0b6b46', minus: readable(0.5, 0.17, hueOf(waits), under(box, `${waits}4d`), 4.6, -0.01),
    'c-night': night(-0.03), 'c-step1': night(0.095, 1.1), 'c-step2': night(0.05, 1.05), 'c-step3': night(0), 'c-lip': night(0.27, 1.35), 'c-scallop': night(0.095, 1.1),
    'c-star': plain ? '#cdc4b1' : color(0.84, 0.07, nh), 'c-moon': mix(day, '#fffaf0', 0.72), 'c-seam': mix(day, '#fffdf6', 0.8), 'c-spot': night(0.2, 1.3), 'c-deep': night(0.2, 1.3), 'c-deep2': night(0.27, 1.35),
    'c-day': day, 'c-day1': mix(day, WHITE, 0.2), 'c-day2': mix(day, WHITE, 0.42), 'c-sunface': mix(day, WHITE, 0.8), 'c-dayfloor': mix(day, ink, 0.06), 'c-hill': waits, 'c-hill2': hill, 'c-daysound': ink,
    'c-ink': ink, 'c-ink2': mix(ink, '#000000', 0.3), 'c-acc': accent, 'c-call': waits, 'c-call2': mix(waits, WHITE, 0.3), 'c-ask': mix(waits, WHITE, 0.58), 'c-askText': ink, 'c-askHover': WHITE, 'c-live': works,
    'c-onNight': plain ? '#f3eee3' : color(0.95, 0.02, nh), 'c-onNight2': plain ? '#d6cfbf' : color(0.86, 0.04, nh), 'c-onDay': ink,
    'c-coat': ink, 'c-edge': '#fff8ea',
  }; // prettier-ignore
}
/** What is different in the dark. */
function forDark(pair) {
  const { night: [, nc, nh], day, waits, works, ink: inkHue, dusk, accent = day, plain } = pair; // prettier-ignore
  const ink = forLight(pair).fg;
  const dark = (L, k = 0.75) => color(L, nc * k, nh);
  const evening = (L, C) => color(L, C * (plain ? 0.25 : 1), dusk);
  const box = dark(0.31);
  const fg = color(0.94, 0.018, nh);
  const line = plain ? '#a39c8d' : color(0.66, 0.05, nh);
  const waiting = color(0.83, 0.11, hueOf(waits));
  return {
    fg, dim: readable(0.76, 0.03, nh, box, 5.5, 0.01), bg: dark(0.25), side: dark(0.2), box, line: dark(0.38), hover: dark(0.355), btn: accent, btnFg: ink, btnHover: mix(accent, WHITE, 0.25),
    sec: dark(0.25), secFg: fg, secHover: dark(0.355), input: dark(0.215), inputLine: line, ph: readable(0.74, 0.03, nh, box, 5, 0.01), focus: day, code: dark(0.36), link: color(0.87, 0.08, hueOf(works)),
    menu: dark(0.29), menuLine: line, ok: '#7be3c1', blue: color(0.84, 0.09, hueOf(works)), orange: waiting, red: '#ff9a8a', purple: color(0.82, 0.09, inkHue), warn: day,
    add: `${works}30`, del: `${waits}38`, plus: readable(0.85, 0.11, 165, under(box, `${works}30`), 4.6, 0.01), minus: readable(0.83, 0.11, hueOf(waits), under(box, `${waits}38`), 4.6, 0.01),
    'c-night': dark(0.21, 0.9), 'c-step1': dark(0.322, 1), 'c-step2': dark(0.28, 1), 'c-step3': dark(0.245, 0.95), 'c-lip': dark(0.49, 1.2), 'c-scallop': dark(0.322, 1), 'c-star': plain ? '#b3ab9a' : color(0.73, 0.07, nh),
    'c-seam': day, 'c-spot': dark(0.42, 1.2), 'c-deep': dark(0.42, 1.2), 'c-day': evening(0.31, 0.085), 'c-day1': evening(0.385, 0.1), 'c-day2': evening(0.47, 0.115), 'c-sunface': day, 'c-dayfloor': evening(0.27, 0.075),
    'c-hill': mix(waits, '#000000', 0.16), 'c-hill2': evening(0.52, 0.13), 'c-daysound': day, 'c-ask': color(0.32, 0.08, hueOf(waits)), 'c-askHover': color(0.4, 0.1, hueOf(waits)), 'c-askText': color(0.94, 0.03, hueOf(waits)),
    'c-onDay': mix(day, WHITE, 0.75),
  }; // prettier-ignore
}

/** The clothes and faces, the same in every pair, so that each chat is known again. */
const CAST = {
  white: '#fff8ea', paper: '#ffffff', eye: '#ffffff', cream: '#ffe9cf', cream2: '#e3d3bd', sun: '#ffcb2e', pink: '#ff7fa8', pink2: '#e2517f', mint: '#6fe0bd', mint2: '#37b894',
  lilac: '#b8a0f7', lilac2: '#8f72dd', coral: '#ff7350', coral2: '#d94f2e', sky: '#9bd4f2', sky2: '#5fa9d0', rose: '#ffb9c8',
}; // prettier-ignore

/** Text on its ground, and the contrast it needs: 7 for what is read for long, 4.5 for the rest. */
const READ = [
  ['fg', 'bg', 7], ['fg', 'box', 7], ['dim', 'box', 4.5], ['c-onDay', 'c-day', 7], ['btnFg', 'btn', 4.5], ['activeFg', 'active', 4.5], ['c-onNight', 'side', 7], ['c-onNight2', 'side', 4.5], ['c-star', 'side', 4.5],
  ['c-askText', 'c-ask', 7], ['c-ink', 'c-call', 4.5], ['orange', 'box', 4.5], ['blue', 'box', 4.5], ['ok', 'box', 4.5], ['red', 'box', 4.5], ['link', 'box', 4.5], ['purple', 'box', 4.5], ['warn', 'bg', 4.5],
  ['c-acc', 'c-step1', 4.5], ['c-live', 'c-step1', 4.5], ['ph', 'input', 4.5], ['secFg', 'sec', 7],
]; // prettier-ignore

function checked(name, colors) {
  for (const [text, ground, need] of [...READ, ...['c-white'].map((w) => [w, 'c-step1', 7])]) {
    const found = contrast(colors[text] ?? CAST[text.slice(2)], colors[ground]);
    if (found < need) throw new Error(`${name}: ${text} on ${ground} has a contrast of ${found.toFixed(2)}, and needs ${need}`);
  }
  // The numbers and signs of a diff, on a color that lets the ground through.
  for (const [text, above] of [['plus', 'add'], ['minus', 'del']]) {
    for (const ground of ['bg', 'box']) {
      const found = contrast(colors[text], under(colors[ground], colors[above]));
      if (found < 4.5) throw new Error(`${name}: ${text} on ${above} over ${ground} has a contrast of ${found.toFixed(2)}, and needs 4.5`);
    }
  } // prettier-ignore
  return colors;
}

// ------------------------------------------------------- a pair for a walk

/** What the walks had from the start, before there were pairs. In VS Code the road is always so (libs/ui/src/road/road.css). */
const VIOLET = {
  light: {
    paper: '#f8f4f1', sheet: '#fcfaf8', side: '#f3eeec', ink: '#3e22ac', inkHover: '#2a1580', onInk: '#fcfaf8', fg: '#221b3d', written: '#1a1333', dim: '#5b5474', written2: '#5b5474', ph: '#6a6382',
    red: '#b3261e', redGround: '#f7e2df', shade: '#1c124873',
  },
  dark: {
    paper: '#161039', sheet: '#1d1646', side: '#120c30', ink: '#cbc2ff', inkHover: '#e6e0ff', onInk: '#161039', fg: '#ebe8fb', written: '#ffffff', dim: '#aea7d2', written2: '#aea7d2', ph: '#a39cc9',
    red: '#ff9a8a', redGround: '#45203f', shade: '#1c124873',
  },
}; // prettier-ignore

/** The pen writes in the night color on a pale day by day, and in the day color on a dark ground of the night's hue by night. */
function walkColors({ night: [nl, nc, nh], day, plain }) {
  const GROUNDS = ['paper', 'sheet', 'side'];
  const pale = (parts) => Object.fromEntries(GROUNDS.map((name, i) => [name, mix(day, WHITE, parts[i])]));
  // 45 % of it, so that the window behind a dialog can still be seen.
  const shade = `${color(nl, nc, nh)}73`;
  const light = pale(plain ? [0.3, 0.65, 0] : [0.8, 0.9, 0.68]);
  const dim = readable(0.5, 0.04, nh, light.side, 6.2, -0.01);
  const dark = Object.fromEntries(GROUNDS.map((name, i) => [name, color([0.22, 0.265, 0.19][i], nc * 0.9, nh)]));
  const dimDark = readable(0.76, 0.03, nh, dark.sheet, 5.5, 0.01);
  const text = color(0.23, Math.min(0.07, nc), nh);
  const textDark = color(0.94, 0.018, nh);
  return {
    light: {
      ...light, ink: plain ? color(nl, nc, nh) : color(0.36, Math.min(0.15, nc * 1.8), nh), inkHover: plain ? color(0.36, nc, nh) : color(0.28, Math.min(0.15, nc * 1.8), nh), onInk: light.sheet,
      fg: text, written: text, dim, written2: dim, ph: dim, red: '#b3261e', redGround: '#f7e2df', shade,
    },
    dark: {
      ...dark, ink: day, inkHover: mix(day, WHITE, 0.35), onInk: dark.paper, fg: textDark, written: textDark, dim: dimDark, written2: dimDark, ph: dimDark, red: '#ff9a8a', redGround: color(0.32, 0.08, 25), shade,
    },
  }; // prettier-ignore
}

/** All text of a walk and what it is on. */
function checkedWalk(name, colors) {
  const read = (text, ground, on = colors[ground]) => {
    const found = contrast(colors[text], on);
    if (found < 4.5) throw new Error(`${name}: ${text} on ${ground} has a contrast of ${found.toFixed(2)}, and needs 4.5`);
  };
  for (const ground of ['paper', 'sheet', 'side']) {
    for (const text of ['ink', 'fg', 'dim', 'red', 'ph']) read(text, ground);
    // A chosen row has 13 % of the ink over it (walk.css).
    read('dim', `a chosen row of ${ground}`, mix(colors[ground], colors.ink, 0.13));
  }
  read('onInk', 'ink');
  read('onInk', 'inkHover');
  read('red', 'redGround');
  read('written', 'paper');
  read('written2', 'paper');
  return colors;
}

/** "62, 34, 172", for the ink that lets the ground through. */
const withInkc = (all) => ({
  inkc: rgb(all.ink)
    .map((v) => Math.round(v * 255))
    .join(', '),
  ...all,
});

// ---------------------------------------------------------------- the files

/** The names that the pages use, which are VS Code's. */
const VSCODE = {
  fg: 'foreground input-foreground dropdown-foreground menu-foreground', dim: 'descriptionForeground disabledForeground', bg: 'editor-background', box: 'sideBar-background', line: 'panel-border widget-border textBlockQuote-border',
  hover: 'list-hoverBackground toolbar-hoverBackground', active: 'list-activeSelectionBackground menu-selectionBackground', activeFg: 'list-activeSelectionForeground menu-selectionForeground',
  btn: 'button-background', btnFg: 'button-foreground', btnHover: 'button-hoverBackground', sec: 'button-secondaryBackground', secFg: 'button-secondaryForeground', secHover: 'button-secondaryHoverBackground',
  input: 'input-background dropdown-background', inputLine: 'input-border', ph: 'input-placeholderForeground', focus: 'focusBorder', badge: 'badge-background', badgeFg: 'badge-foreground', code: 'textCodeBlock-background',
  link: 'textLink-foreground textLink-activeForeground', menu: 'menu-background editorWidget-background', menuLine: 'menu-border editorWidget-border',
  ok: 'testing-iconPassed charts-green debugTokenExpression-number', blue: 'charts-blue progressBar-background terminal-ansiCyan', orange: 'charts-orange symbolIcon-classForeground debugTokenExpression-string',
  red: 'errorForeground charts-red inputValidation-errorBorder', purple: 'charts-purple symbolIcon-functionForeground debugTokenExpression-name terminal-ansiBrightMagenta', warn: 'editorWarning-foreground charts-yellow inputValidation-warningBorder',
  add: 'diffEditor-insertedLineBackground', del: 'diffEditor-removedLineBackground', plus: 'gitDecoration-addedResourceForeground', minus: 'gitDecoration-deletedResourceForeground', 'c-ask': 'inputValidation-errorBackground',
}; // prettier-ignore

const rule = (selector, all) => `${selector} { ${Object.entries(all).map(([k, v]) => `--${k}: ${v};`).join(' ')} }`; // prettier-ignore
const prefixed = (all, by) => Object.fromEntries(Object.entries(all).map(([k, v]) => [`${by}${k}`, v]));
const onlyDrawn = (all) => Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('c-')));
/** For the names of VS Code, and the few that it has none for. */
const forPages = (all) => ({
  ...onlyDrawn(all),
  ...Object.fromEntries(Object.entries(all).flatMap(([k, v]) => (VSCODE[k] ?? '').split(' ').filter(Boolean).map((name) => [`vscode-${name}`, v]))), // prettier-ignore
  fg: all.fg,
  side: all.side,
  box: all.box,
});

/** For a page, or for a sample of the pair in a page with another one. Twice, so that it counts more than what the plain style says for :root. */
const inPair = (id) => `[data-colors="${id}"][data-colors]`;

/** The same, and for the road inside, which has colors of its own from road.css. */
const inPen = (id) => `[data-pen="${id}"][data-pen], [data-pen="${id}"][data-pen] .road`;

const NOTE = '/* Made by scripts/colorPairs.mjs. Change the pairs there. */';

export function files() {
  const walks = Object.entries({ violet: VIOLET, ...Object.fromEntries(Object.entries(PAIRS).map(([id, pair]) => [id, walkColors(pair)])) }).map(([id, { light, dark }]) => ({
    id,
    day: withInkc(checkedWalk(`${id}, light`, light)),
    dark: withInkc(checkedWalk(`${id}, dark`, dark)),
  }));
  const all = Object.entries(PAIRS).map(([id, pair]) => {
    const day = checked(`${id}, light`, forLight(pair));
    return { id, day, night: forDark(pair), dark: checked(`${id}, dark`, { ...day, ...forDark(pair) }) };
  });
  const cast = prefixed(CAST, 'c-');
  const [paper] = all;
  return {
    [FOR_APP]: `${NOTE}\n${rule(':root', cast)}\n${all.map(({ id, day }) => rule(inPair(id), forPages(day))).join('\n')}\n@media (prefers-color-scheme: dark) {\n${all
      .map(({ id, dark }) => `  ${rule(inPair(id), forPages(dark))}`)
      .join('\n')}\n}\n`,
    [FOR_LOOK]: `${NOTE}\n${rule(':root:not([data-colors]) .choirs', { ...cast, ...onlyDrawn(paper.day) })}\n${rule(':root:not([data-colors]) :is(.vscode-dark, .vscode-high-contrast:not(.vscode-high-contrast-light)) .choirs', onlyDrawn(paper.night))}\n`,
    [FOR_WALKS]: `${NOTE}\n${walks.map(({ id, day }) => rule(inPen(id), day)).join('\n')}\n@media (prefers-color-scheme: dark) {\n${walks.map(({ id, dark }) => `  ${rule(inPen(id), dark)}`).join('\n')}\n}\n`,
  };
}

if (process.argv[1] === import.meta.filename) {
  for (const [file, text] of Object.entries(files())) {
    const at = path.join(root, file);
    if (!process.argv.includes('--check')) fs.writeFileSync(at, text);
    else if (fs.readFileSync(at, 'utf8') !== text) throw new Error(`${file} is not as scripts/colorPairs.mjs makes it. Run "node scripts/colorPairs.mjs"`);
  }
}
