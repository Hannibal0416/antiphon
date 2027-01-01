import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal, type ITheme } from '@xterm/xterm';
import type { ForEngine } from '@antiphon/shared/desk/messages';
import { make } from '../elements';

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
let isAllowed = false;
function allowColors(): void {
  if (isAllowed) return;
  isAllowed = true;
  HTMLSpanElement.prototype.setAttribute = function (name: string, value: string) {
    if (name === 'style') this.style.cssText = value;
    else Element.prototype.setAttribute.call(this, name, value);
  };
}

type Distribute<T> = T extends { shell: string } ? Omit<T, 'shell'> : never;
/** What a screen tells its shell. */
export type ToShell = Distribute<Extract<ForEngine, { type: 'shellOpen' | 'shellInput' | 'shellSize' | 'shellDrawn' }>>;

/** One terminal as the user sees it. What its shell prints is drawn also while it is hidden, so it has to stay until it isn't in this window any more. */
export class Screen {
  readonly element = make('div', 'screen');
  private readonly xterm: Terminal;
  private readonly fitting = new FitAddon();
  private readonly sheet: CSSStyleSheet;
  /** Its shell was told how large it is. */
  private isOpen = false;
  private hasEnded = false;
  /** How much of what was printed before is still being drawn. */
  private replaying = 0;

  /** It has to be in the page already, because xterm measures its letters there. */
  constructor(
    place: HTMLElement,
    private readonly send: (command: ToShell) => void,
  ) {
    allowColors();
    place.append(this.element);
    const styles = getComputedStyle(document.documentElement);
    const xterm = (this.xterm = new Terminal({
      scrollback: LINES,
      fontFamily: styles.getPropertyValue('--vscode-editor-font-family').trim() || 'Menlo, monospace',
      fontSize: parseFloat(styles.getPropertyValue('--vscode-editor-font-size')) || 12,
      theme: this.theme(),
      // Programs choose their colors for a dark terminal or for a light one, and this can be either.
      minimumContrastRatio: 4.5,
      macOptionIsMeta: false,
      // For `unicode` below, which xterm still calls proposed.
      allowProposedApi: true,
    }));
    xterm.loadAddon(this.fitting);
    // xterm gives an emoji one cell unless told otherwise, and shells and programs count two.
    xterm.loadAddon(new Unicode11Addon());
    xterm.unicode.activeVersion = '11';
    xterm.open(this.element);
    this.sheet = allowStyles(xterm.element!);
    // The keys of the menu, which xterm would take for itself.
    xterm.attachCustomKeyEventHandler((e) => !(e.ctrlKey && e.code === 'Backquote') && !(e.metaKey && e.code === 'Backslash'));
    xterm.onData((text) => {
      // A program once asked for something that xterm answers, and it has its answer.
      if (this.replaying) return;
      if (!this.hasEnded) return send({ type: 'shellInput', text });
      if (!text.includes('\r')) return;
      this.hasEnded = false;
      this.open();
    });
    xterm.onResize(({ cols, rows }) => this.isOpen && send({ type: 'shellSize', cols, rows }));
  }

  private open(): void {
    this.isOpen = true;
    const { cols, rows } = this.xterm;
    this.send({ type: 'shellOpen', cols, rows });
  }

  focus(): void {
    this.xterm.focus();
  }

  /**
   * The first time, this also opens its shell, so what is around it has to have its place by then. For each other size,
   * a shell that goes on from before prints its prompt again, and a long one then covers the output above it.
   */
  fit(): void {
    this.fitting.fit();
    if (!this.isOpen) this.open();
  }

  /** The styles around it name the colors of the page, so they come back as plain colors. */
  private theme(): ITheme {
    const { color, backgroundColor } = getComputedStyle(this.element);
    return { foreground: color, background: backgroundColor, cursor: color, cursorAccent: backgroundColor, selectionBackground: 'rgba(128, 128, 128, 0.35)' };
  }

  /** The page has other colors now. */
  paint(): void {
    this.xterm.options.theme = this.theme();
  }

  output(text: string, again?: boolean): void {
    if (again) this.replaying++;
    this.xterm.write(text, () => {
      if (again) this.replaying--;
      this.send({ type: 'shellDrawn', count: text.length });
    });
  }

  ended(code?: number, error?: string): void {
    this.hasEnded = true;
    const says = error === undefined ? `The shell has ended (code ${code}). Press Enter for a new one.` : `The shell could not start: ${error}. Press Enter to try again.`;
    this.xterm.write(`\r\n${says}\r\n`);
  }

  close(): void {
    this.xterm.dispose();
    this.element.remove();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== this.sheet);
  }
}
