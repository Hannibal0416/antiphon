import type { TestContext } from 'node:test';
import type { AppHas } from '@antiphon/shared/app';
import { host, setHost, type ChangedFile, type Choice, type Host, type ListOptions, type Message, type Picked, type ProjectFile, type SecretQuestion, type Tone } from '@antiphon/core/host';

type Asked =
  | { kind: 'tell' | 'ask'; tone: Tone; text: string; detail?: string; waits?: boolean; actions: string[] }
  | { kind: 'pick' | 'pickMany'; items: Choice[]; options: ListOptions<Choice> }
  | { kind: 'text'; title: string; value: string }
  | { kind: 'files'; title: string; files?: boolean; folders?: boolean; many?: boolean };

const before = new WeakMap<TestContext, Host>();

/** An app that isn't VS Code. It answers questions with `answers`, in this order, and writes down what it is asked to do. */
export function otherApp(t: TestContext, settings: Record<string, Record<string, unknown>> = {}, has: Partial<AppHas> = {}) {
  // A second one in the same test must not bring back the first.
  if (!before.has(t)) {
    const was = host();
    before.set(t, was);
    t.after(() => setHost(was));
  }
  const kept = new Map<string, string>();
  const app = {
    folder: undefined as string | undefined,
    answer: (_: SecretQuestion): string | undefined => undefined,
    files: [] as ProjectFile[],
    /** Files with changes that are not saved. */
    unsaved: [] as string[],
    kept,
    errors: [] as string[],
    /** Whatever was shown, in order. */
    asked: [] as Asked[],
    /** Each gets what is asked. Without one, the user doesn't answer. Notes without buttons need none. */
    answers: [] as ((asked: any) => unknown)[],
    /** What it was asked to do, such as `['openFile', '/a', 3]`. */
    did: [] as unknown[][],
    watched: [] as { folder: string; pattern: string; changed(): void; gone: boolean }[],
    /** What was shown, in short. */
    shown: () => app.asked.map((a) => ('text' in a ? `${a.kind} ${a.tone}: ${a.text}` : 'title' in a ? `${a.kind}: ${a.title}` : `${a.kind}: ${a.options.title}`)),
  };
  const next = async (asked: Asked): Promise<any> => {
    app.asked.push(asked);
    if (asked.kind === 'tell' && !asked.actions.length) return undefined;
    return app.answers.shift()?.(asked);
  };
  const say =
    (kind: 'tell' | 'ask') =>
    (tone: Tone, what: string | Message, ...actions: string[]) =>
      next({ kind, tone, ...(typeof what === 'string' ? { text: what } : what), actions });
  const does =
    <A extends unknown[]>(name: string) =>
    async (...args: A): Promise<any> => {
      app.did.push([name, ...args]);
      return true;
    };
  const it: Host = {
    app: {
      name: 'Test App',
      macName: 'Test App',
      newWindow: 'a new window',
      notTrusted: (projects) => [`Say at the Mac that you trust ${projects}.`],
      has: {
        voice: true,
        screen: true,
        editor: false,
        openFiles: true,
        pages: false,
        claudePanel: false,
        trustPage: false,
        mac: true,
        phone: true,
        awake: true,
        finder: true,
        trash: true,
        browserWindow: true,
        ...has,
      },
      picksToTalk: true,
      windowsPid: () => 1,
    },
    root: '/app',
    language: 'en',
    secrets: { get: async (k) => kept.get(k), store: async (k, v) => void kept.set(k, v), delete: async (k) => void kept.delete(k) },
    folder: () => app.folder,
    settings: (of) => ({ get: <T>(name: string, fallback: T) => (settings[of]?.[name] as T | undefined) ?? fallback }),
    saveSetting: async (name, value) => {
      app.did.push(['saveSetting', name, value]);
      (settings.antiphon ??= {})[name] = value;
    },
    askSecret: async (question) => app.answer(question),
    showError: (text) => void app.errors.push(text),
    tell: say('tell'),
    ask: say('ask'),
    askText: (title, value) => next({ kind: 'text', title, value }),
    pick: <T extends Choice>(items: T[], options: ListOptions<T>): Promise<Picked<T> | undefined> => next({ kind: 'pick', items, options: options as unknown as ListOptions<Choice> }),
    pickMany: <T extends Choice>(items: T[], options: ListOptions<T>): Promise<T[] | undefined> => next({ kind: 'pickMany', items, options: options as unknown as ListOptions<Choice> }),
    chooseFiles: ({ title, files, folders, many }) => next({ kind: 'files', title, files, folders, many }),
    progress: async (_, work) => work(new AbortController().signal),
    openFile: does('openFile'),
    showFolder: does('showFolder'),
    showInFinder: does('showInFinder'),
    trash: does('trash'),
    watch: (folder, pattern, changed) => {
      const w = { folder, pattern, changed, gone: false };
      app.watched.push(w);
      return { dispose: () => void (w.gone = true) };
    },
    projectFiles: async () => app.files,
    saveOpen: does('saveOpen'),
    unsaved: (files) => files.filter((f) => app.unsaved.includes(f)),
    showChanges: async (title: string, files: ChangedFile[]) => void app.did.push(['showChanges', title, files]),
    openOutside: does('openOutside'),
    copy: does('copy'),
    runInTerminal: does('runInTerminal'),
    typeInTerminal: does('typeInTerminal'),
    run: does('run'),
  };
  setHost(it);
  return Object.assign(app, { host: it });
}

/** Picks the line with this label, or presses this button. */
export const press =
  (label: string) =>
  (asked: Asked): unknown => {
    if ('actions' in asked) return asked.actions.find((a) => a === label);
    if (!('items' in asked)) return undefined;
    const item = asked.items.find((i) => i.label === label);
    return asked.kind === 'pickMany' ? item && [item] : item && { item };
  };
