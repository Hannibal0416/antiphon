import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal, type ITheme } from '@xterm/xterm';
import type { DeskCommand, DeskProject, DeskState } from '@antiphon/shared/desk/messages';
import { make } from '../elements';
import { projectOf } from './state';

// The terminal pane below the chats: one terminal for each project, which is kept while another one is in front or the pane is hidden.

/** In pixels. The styles keep enough of the chats, whatever is dragged. */
const FIRST_HEIGHT = 240;
const LEAST_HEIGHT = 100;
/** How far back the user can scroll. */
const LINES = 5000;

/**
 * The Content-Security-Policy of the window blocks the styles that xterm writes, and it stays as it is.
 * A script may set styles as objects, so the same rules go in that way.
 */
function allowStyles(inside: HTMLElement): CSSStyleSheet {
  const sheet = new CSSStyleSheet();
  const copy = () => sheet.replaceSync([...inside.querySelectorAll('style')].map((s) => s.textContent).join('\n'));
  new MutationObserver((changes) => {
    // What is printed changes all the time, the styles rarely.
    const isStyle = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest('style');
    if (changes.some((c) => isStyle(c.target) || [...c.addedNodes].some(isStyle))) copy();
  }).observe(inside, { childList: true, characterData: true, subtree: true });
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  copy();
  return sheet;
}

/** xterm gives some letters their colors with an attribute, which is blocked too. */
function allowColors(): void {
  HTMLSpanElement.prototype.setAttribute = function (name: string, value: string) {
    if (name === 'style') this.style.cssText = value;
    else Element.prototype.setAttribute.call(this, name, value);
  };
}

interface OfProject {
  xterm: Terminal;
  fit: FitAddon;
  place: HTMLElement;
  sheet: CSSStyleSheet;
  hasEnded: boolean;
  /** How much of what was printed before is still being drawn. */
  replaying: number;
}

export function terminalPane(o: { send(command: DeskCommand): void; toChat(): void }) {
  const pane = make('section', 'shell');
  pane.setAttribute('aria-label', 'Terminal');
  pane.hidden = true;
  pane.style.flexBasis = `${FIRST_HEIGHT}px`;
  const grip = make('div', 'grip');
  grip.setAttribute('role', 'separator');
  grip.setAttribute('aria-orientation', 'horizontal');
  const screens = make('div', 'screens');
  pane.append(grip, screens);
  allowColors();

  const terminals = new Map<string, OfProject>();
  /** For the whole window. */
  let isShown = false;
  /** The project whose terminal is to be seen. */
  let front: string | undefined;

  const current = () => (front === undefined ? undefined : terminals.get(front));
  const openOne = (state: DeskState): DeskProject | undefined => {
    const project = projectOf(state);
    return project?.state === 'open' ? project : undefined;
  };

  function theme(): ITheme {
    // The styles of the pane name the colors of the page, so they come back as plain colors.
    const { color, backgroundColor } = getComputedStyle(pane);
    return { foreground: color, background: backgroundColor, cursor: color, cursorAccent: backgroundColor, selectionBackground: 'rgba(128, 128, 128, 0.35)' };
  }

  function paint(): void {
    const colors = theme();
    for (const { xterm } of terminals.values()) xterm.options.theme = colors;
  }
  // Another style is an attribute of the page, and light or dark is a class of its body.
  new MutationObserver(paint).observe(document.documentElement, { attributes: true });
  new MutationObserver(paint).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  function create(project: string): OfProject {
    const place = make('div', 'screen');
    screens.append(place);
    const styles = getComputedStyle(document.documentElement);
    const xterm = new Terminal({
      scrollback: LINES,
      fontFamily: styles.getPropertyValue('--vscode-editor-font-family').trim() || 'Menlo, monospace',
      fontSize: parseFloat(styles.getPropertyValue('--vscode-editor-font-size')) || 12,
      theme: theme(),
      // Programs choose their colors for a dark terminal or for a light one, and this can be either.
      minimumContrastRatio: 4.5,
      macOptionIsMeta: false,
      // For `unicode` below, which xterm still calls proposed.
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    xterm.loadAddon(fit);
    // xterm gives an emoji one cell unless told otherwise, and shells and programs count two.
    xterm.loadAddon(new Unicode11Addon());
    xterm.unicode.activeVersion = '11';
    xterm.open(place);
    const it: OfProject = { xterm, fit, place, sheet: allowStyles(xterm.element!), hasEnded: false, replaying: 0 };
    terminals.set(project, it);
    // The key of the menu item, which xterm would take for itself.
    xterm.attachCustomKeyEventHandler((e) => !(e.ctrlKey && e.code === 'Backquote'));
    fit.fit();
    const open = () => o.send({ type: 'shellOpen', project, cols: xterm.cols, rows: xterm.rows });
    xterm.onData((text) => {
      // A program once asked for something that xterm answers, and it has its answer.
      if (it.replaying) return;
      if (!it.hasEnded) return o.send({ type: 'shellInput', project, text });
      if (!text.includes('\r')) return;
      it.hasEnded = false;
      open();
    });
    xterm.onResize(({ cols, rows }) => o.send({ type: 'shellSize', project, cols, rows }));
    open();
    return it;
  }

  function remove(project: string): void {
    const it = terminals.get(project)!;
    terminals.delete(project);
    it.xterm.dispose();
    it.place.remove();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== it.sheet);
  }

  function draw(state: DeskState): void {
    for (const id of terminals.keys()) if (!state.projects.some((p) => p.id === id && p.state === 'open')) remove(id);
    const project = openOne(state);
    front = isShown ? project?.id : undefined;
    pane.hidden = front === undefined;
    for (const [id, it] of terminals) it.place.hidden = id !== front;
    if (front === undefined) return;
    const it = current();
    if (it) {
      it.place.hidden = false;
      it.fit.fit();
    } else create(front);
  }

  new ResizeObserver(() => current()?.fit.fit()).observe(screens);

  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture?.(e.pointerId);
    // The pages in the frames are programs of their own, which would else get the pointer while it is over them.
    pane.classList.add('dragged');
    const move = (m: PointerEvent) => (pane.style.flexBasis = `${Math.max(LEAST_HEIGHT, pane.getBoundingClientRect().bottom - m.clientY)}px`);
    const stop = () => {
      pane.classList.remove('dragged');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', stop);
      grip.removeEventListener('pointercancel', stop);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', stop);
    grip.addEventListener('pointercancel', stop);
  });

  return {
    place: pane,
    draw,
    hasFocus: () => pane.contains(document.activeElement),
    toggle(state: DeskState): void {
      if (!openOne(state)) return;
      isShown = !isShown;
      draw(state);
      if (isShown) current()?.xterm.focus();
      else o.toChat();
    },
    output(project: string, text: string, again?: boolean): void {
      const it = terminals.get(project);
      if (!it) return;
      if (again) it.replaying++;
      it.xterm.write(text, () => {
        if (again) it.replaying--;
        o.send({ type: 'shellDrawn', project, count: text.length });
      });
    },
    ended(project: string, code?: number, error?: string): void {
      const it = terminals.get(project);
      if (!it) return;
      it.hasEnded = true;
      const says = error === undefined ? `The shell has ended (code ${code}). Press Enter for a new one.` : `The shell could not start: ${error}. Press Enter to try again.`;
      it.xterm.write(`\r\n${says}\r\n`);
    },
  };
}
