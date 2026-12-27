import * as path from 'node:path';

/** Reads what the user set. */
export interface Settings {
  /** `fallback` counts if neither the user nor package.json says anything. */
  get<T>(name: string, fallback: T): T;
}

/** Where tokens and keys are kept, which on a Mac is the Keychain. */
export interface Secrets {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export interface SecretQuestion {
  title: string;
  prompt: string;
  placeHolder: string;
  /** What is wrong with the text so far, or undefined. */
  problem(text: string): string | undefined;
}

/**
 * The app that Antiphon runs in. Today that is only VS Code (`vscodeHost.ts`). Whatever isn't about an editor asks this
 * instead of `vscode`, so that another app can use the same code. `test/unit/imports.test.ts` says which files may
 * still use `vscode`.
 */
export interface Host {
  /** The folder with what ships with Antiphon: `helpers/`, `ready-made/` and `dist/`. */
  readonly root: string;
  readonly secrets: Secrets;
  /** The project that is open. */
  folder(): string | undefined;
  /** As they are now, so don't keep it. The ones of Claude Code are only read: Antiphon never changes another agent's settings. */
  settings(of: 'antiphon' | 'claudeCode'): Settings;
  /** The answer isn't shown while it is typed. Undefined if the user gave none. */
  askSecret(question: SecretQuestion): PromiseLike<string | undefined>;
  showError(text: string): void;
  /** Says that something is going on until it is done. */
  progress<T>(title: string, work: () => Promise<T>): PromiseLike<T>;
}

let current: Host | undefined;

/** The first thing an app does. */
export function setHost(host: Host): void {
  current = host;
}

/** Ask for it when it is needed, never while a file is loaded, because then it isn't set yet. */
export function host(): Host {
  if (!current) throw new Error('Antiphon asked for its host before setHost() was called');
  return current;
}

/** The path of something that ships with Antiphon, such as `shipped('helpers', 'tools.mjs')`. */
export const shipped = (...parts: string[]): string => path.join(host().root, ...parts);
