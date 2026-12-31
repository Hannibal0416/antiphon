import * as path from 'node:path';

const gone = { dispose() {} };

/** Whatever is asked of it, it has, and gives back more of the same. */
function anything(has: object = {}): any {
  // A function, because it can also be called, and made with `new`.
  return new Proxy(
    Object.assign(function () {}, has),
    {
      get: (target, name) => {
        if (Object.hasOwn(has, name)) return Reflect.get(target, name);
        return typeof name === 'symbol' || name === 'then' ? undefined : anything();
      },
      apply: () => anything(gone),
      construct: () => anything(gone),
    },
  );
}

/** Enough of VS Code to start the built extension, with the settings that package.json gives, except these. */
export function standInVSCode(manifest: any, settings: Record<string, unknown>, folder: string) {
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  const file = (fsPath: string) => ({ scheme: 'file', path: fsPath, fsPath });
  const defaults = manifest.contributes.configuration.properties;
  const getConfiguration = (of: string) => ({
    get: (name: string, fallback: unknown) => settings[`${of}.${name}`] ?? defaults[`${of}.${name}`]?.default ?? fallback,
    inspect: () => undefined,
    update: async () => {},
  });
  /** What it was told, for looking at it. */
  const told = { bars: [] as { priority: number; command: any; text: string; shown: boolean }[], ran: [] as unknown[][], settings: (_: { affectsConfiguration(name: string): boolean }): void => {} };
  const createStatusBarItem = (_: number, priority: number) => {
    const bar = { priority, command: undefined, text: '', shown: false, show: () => (bar.shown = true), hide: () => (bar.shown = false), dispose() {} };
    told.bars.push(bar);
    return bar;
  };
  const tabGroups = anything({ all: [], activeTabGroup: { tabs: [] } });
  // A plain object: the built extension copies what is in it.
  const vscode = {
    workspace: anything({
      workspaceFolders: [{ uri: file(folder) }],
      isTrusted: true,
      textDocuments: [],
      getConfiguration,
      onDidChangeConfiguration: (f: typeof told.settings) => ((told.settings = f), gone),
    }),
    window: anything({ tabGroups, createStatusBarItem, visibleTextEditors: [], activeTextEditor: undefined, state: { focused: true } }),
    commands: anything({ registerCommand: (name: string, run: () => unknown) => (commands.set(name, run), gone), executeCommand: async (...args: unknown[]) => void told.ran.push(args) }),
    version: '1.106.0',
    env: anything({ appName: 'VS Code', language: 'en', uriScheme: 'vscode', remoteName: undefined, uiKind: 1 }),
    Uri: { file, parse: file, joinPath: (from: { fsPath: string }, ...parts: string[]) => file(path.join(from.fsPath, ...parts)) },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1 },
    UIKind: { Desktop: 1, Web: 2 },
    ...Object.fromEntries(
      ['EventEmitter', 'ThemeColor', 'ThemeIcon', 'TreeItem', 'RelativePattern', 'TabInputCustom', 'TabInputNotebook', 'TabInputWebview', 'TabInputTextDiff'].map((name) => [name, anything()]),
    ),
  };
  return { vscode, commands, file, told };
}
