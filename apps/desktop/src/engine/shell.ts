import * as fs from 'node:fs';
import * as os from 'node:os';
import type { ForDesk } from '@antiphon/shared/desk/messages';
import * as pty from 'node-pty';

/** How much of the output is kept for a page that comes later. */
const KEPT = 200_000;
/** The program waits while the page has this much left to draw, until it is down to that. */
const FULL = 100_000;
const EMPTY = 5_000;
/** What says how the terminal around the app is, not this one. */
const NOT_OURS = ['TMUX', 'TMUX_PANE', 'STY', 'COLUMNS', 'LINES'];

/** The environment of the engine. Without a locale, programs take letters that are not English for bytes; Terminal sets one too. */
function environment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of NOT_OURS) delete env[name];
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LC_CTYPE = 'UTF-8';
  return env;
}

/** The shell of a project, for the terminal pane. It runs whether or not there is a page that shows it. */
export function shellOf(folder: string, send: (event: ForDesk) => void) {
  let running: pty.IPty | undefined;
  /** The end of what the shell printed. */
  let kept = '';
  /** What was sent and not yet drawn. */
  let waiting = 0;
  /** No page to send to, until the next `open`. */
  let gone = false;
  /** How the shell ended, if no page has heard it. */
  let unheard: ForDesk | undefined;

  function output(text: string, again?: true): void {
    send({ type: 'shellOutput', text, ...(again && { again }) });
    waiting += text.length;
    if (waiting > FULL) running?.pause();
  }

  function start(cols: number, rows: number): void {
    const shell = process.env.SHELL || os.userInfo().shell || '/bin/zsh';
    kept = '';
    waiting = 0;
    let started: pty.IPty;
    try {
      // node-pty would start either way, and only end at once without a word.
      fs.accessSync(shell, fs.constants.X_OK);
      fs.statSync(folder);
      started = pty.spawn(shell, ['-l'], { name: 'xterm-256color', cols, rows, cwd: folder, env: environment() });
    } catch (err) {
      return send({ type: 'shellEnded', error: (err as Error).message });
    }
    running = started;
    started.onData((text) => {
      if (running !== started) return;
      kept = (kept + text).slice(-KEPT);
      if (!gone) output(text);
    });
    started.onExit(({ exitCode, signal }) => {
      if (running !== started) return;
      running = undefined;
      const ended: ForDesk = { type: 'shellEnded', code: signal ? 128 + signal : exitCode };
      if (gone) unheard = ended;
      else send(ended);
    });
  }

  /** A pane can be too small for a single letter, which a shell can't have. */
  const whole = (n: number) => Math.max(1, Math.floor(n) || 1);

  return {
    open(cols: number, rows: number): void {
      gone = false;
      if (!running && !unheard) return start(whole(cols), whole(rows));
      this.size(cols, rows);
      waiting = 0;
      output(kept, true);
      if (unheard) send(unheard);
      unheard = undefined;
      this.drawn(0);
    },
    input(text: string): void {
      running?.write(text);
    },
    size(cols: number, rows: number): void {
      try {
        running?.resize(whole(cols), whole(rows));
      } catch {
        // It just ended.
      }
    },
    drawn(count: number): void {
      waiting = Math.max(0, waiting - count);
      if (waiting < EMPTY) running?.resume();
    },
    /** The window is gone: nobody draws, so nothing may wait for that. */
    quiet(): void {
      gone = true;
      this.drawn(waiting);
    },
    /** As when a window of Terminal is closed: only what was told to stay goes on. */
    end(): void {
      running?.kill();
      running = undefined;
      unheard = undefined;
    },
  };
}
