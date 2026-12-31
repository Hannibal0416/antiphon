/** Stands in for VS Code in tests that run outside it. Settings have their defaults, except the ones here. */
const SETTINGS: Record<string, unknown> = { replyMode: 'text' };

export const workspace = {
  onDidSaveTextDocument: () => ({ dispose() {} }),
  getConfiguration: () => ({ get: (key: string, fallback: unknown) => SETTINGS[key] ?? fallback }),
};
export const window = { withProgress: (_: unknown, work: () => unknown) => work() };
export const commands = { executeCommand: async (..._: unknown[]): Promise<unknown> => undefined };
export const ConfigurationTarget = { Global: 1, Workspace: 2 };
export const ProgressLocation = { Window: 10, Notification: 15 };
export class ThemeIcon {
  constructor(readonly id: string) {}
}
export class RelativePattern {
  constructor(
    readonly base: unknown,
    readonly pattern: string,
  ) {}
}
export class Range {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}
export const QuickPickItemKind = { Separator: -1 };
/** The oldest one that package.json allows. */
export const version = '1.106.0';
export const env = { language: 'en' };
export class TabInputCustom {}
export class TabInputNotebook {}
export const Uri = { joinPath: (...parts: string[]) => parts.join('/'), file: (file: string) => file };
export const ViewColumn = { Active: -1 };
/** Filled by the tests that need them. */
export const debug: Record<string, unknown> = {};
export const extensions: Record<string, unknown> = {};
export const ThemeColor = ThemeIcon;
export const StatusBarAlignment = { Left: 1, Right: 2 };
