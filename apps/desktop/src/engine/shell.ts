import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ShellSays } from '@antiphon/shared/desk/messages';
import * as pty from 'node-pty';

/** How much of the output is kept for a page that comes later. */
const KEPT = 200_000;
/** The program waits while the page has this much left to draw, until it is down to that. */
const FULL = 100_000;
const EMPTY = 5_000;
/** So soon after something is printed it looks which program is in front, and so often otherwise: one can begin without a word. */
const LOOK_MS = 200;
const LOOK_AGAIN_MS = 1000;
/** What says how the terminal around the app is, not this one. */
const NOT_OURS = ['TMUX', 'TMUX_PANE', 'STY', 'COLUMNS', 'LINES'];

/** What runs in a terminal first, instead of the user's shell. */
export interface First {
  file: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  /** It ended, in whatever way. */
  done?(): void;
}

/** The environment of the engine. Without a locale, programs take letters that are not English for bytes; Terminal sets one too. */
function environment(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...from };
  for (const name of NOT_OURS) delete env[name];
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LC_CTYPE = 'UTF-8';
  return env;
}

export const userShell = () => process.env.SHELL || os.userInfo().shell || '/bin/zsh';

/**
 * The user typed `exit`, or what it ran is done. 130 is what Ctrl+C leaves, and a shell that is left right after that
 * ends with it too, though nothing went wrong.
 */
export const endedWell = (code?: number): boolean => code === 0 || code === 130;

/** The shell of a terminal. It runs whether or not there is a page that shows it. `named` hears which program is in front in it. */
export function shellOf(folder: string, send: (event: ShellSays) => void, named: (title: string) => void = () => {}, first?: First) {
  let running: pty.IPty | undefined;
  /** The end of what the shell printed. */
  let kept = '';
  /** What was sent and not yet drawn. */
  let waiting = 0;
  /** No page to send to, until the next `open`. */
  let gone = false;
  /** How the shell ended, if no page has heard it. */
  let unheard: ShellSays | undefined;
  let title = path.basename(first?.file ?? userShell());
  let looks: NodeJS.Timeout | undefined;
  let looksAgain: NodeJS.Timeout | undefined;

  /** macOS says nothing when another program comes to the front. */
  function look(): void {
    const now = running?.process;
    if (!now || now === title) return;
    title = now;
    named(title);
  }

  function lookSoon(): void {
    looks ??= setTimeout(() => {
      looks = undefined;
      look();
    }, LOOK_MS);
  }

  function stopLooking(): void {
    clearTimeout(looks);
    clearInterval(looksAgain);
    looks = undefined;
  }

  function output(text: string, again?: true): void {
    send({ type: 'shellOutput', text, ...(again && { again }) });
    waiting += text.length;
    if (waiting > FULL) running?.pause();
  }

  function start(cols: number, rows: number): void {
    const { file, args, env, done } = first ?? { file: userShell(), args: ['-l'] };
    // After it, the terminal is one like any other.
    first = undefined;
    kept = '';
    waiting = 0;
    let started: pty.IPty;
    try {
      // node-pty would start either way, and only end at once without a word.
      fs.accessSync(file, fs.constants.X_OK);
      fs.statSync(folder);
      started = pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: folder, env: environment(env) });
    } catch (err) {
      done?.();
      return send({ type: 'shellEnded', error: (err as Error).message });
    }
    running = started;
    looksAgain = setInterval(look, LOOK_AGAIN_MS);
    started.onData((text) => {
      if (running !== started) return;
      kept = (kept + text).slice(-KEPT);
      if (!gone) output(text);
      lookSoon();
    });
    started.onExit(({ exitCode, signal }) => {
      done?.();
      if (running !== started) return;
      running = undefined;
      stopLooking();
      const ended: ShellSays = { type: 'shellEnded', code: signal ? 128 + signal : exitCode };
      // One that ended well is done, and no page has to hear why.
      if (gone && !endedWell(ended.code)) unheard = ended;
      else send(ended);
    });
  }

  /** A pane can be too small for a single letter, which a shell can't have. */
  const whole = (n: number) => Math.max(1, Math.floor(n) || 1);

  return {
    get title(): string {
      return title;
    },
    /** Before a page shows it. What it prints is kept until then. */
    begin(): void {
      gone = true;
      start(80, 24);
    },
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
      stopLooking();
      running?.kill();
      running = undefined;
      unheard = undefined;
    },
  };
}
