import type { SettingItem } from '@antiphon/shared/desk/messages';
import { COLORS, type Style, WALK_COLORS } from '@antiphon/shared/desk/style';
import { isObject, type JsonFile } from './files';

/** What VS Code's package.json says about a setting. */
export interface Declared {
  type: string;
  default: unknown;
  description: string;
  enum?: string[];
  enumDescriptions?: string[];
}

/** For what VS Code has and this app hasn't: a chat in the side bar that asks what to go on with. */
export const LEFT_OUT = ['sessionOnStart'];

const ABOUT: Record<string, string> = {
  agent: 'Who you talk to in a new conversation.',
  shareEditor: 'Tell the agent which file you have open next to the chat, and send what you have selected in it, with each message. The chat shows what is shared.',
  schedules: 'Turn on the scheduler: schedules then start workflows or ask assistants at set times while Antiphon is open. Each run uses your limits.',
  projectsFolder: 'Where the app makes new projects, also those from /newcode in the remote chat.',
  configDir: 'Advanced: another config folder for Claude Code. Leave empty (recommended) to use the same account and sessions as Claude Code.',
};

/** Where a file opens that is clicked in a chat. The app shows changes, but it is no editor. */
export const EDITORS: Record<string, { label: string; url?: (file: string, line?: number) => string }> = {
  '': { label: 'The text editor of the Mac' },
  vscode: { label: 'Visual Studio Code', url: (file, line) => `vscode://file${file}${line ? `:${line}` : ''}` },
  insiders: { label: 'VS Code Insiders', url: (file, line) => `vscode-insiders://file${file}${line ? `:${line}` : ''}` },
  cursor: { label: 'Cursor', url: (file, line) => `cursor://file${file}${line ? `:${line}` : ''}` },
  windsurf: { label: 'Windsurf', url: (file, line) => `windsurf://file${file}${line ? `:${line}` : ''}` },
  zed: { label: 'Zed', url: (file, line) => `zed://file${file}${line ? `:${line}` : ''}` },
};

/** What is usual here, but not in VS Code. */
const USUAL: Record<string, unknown> = { look: 'choirs' };

/** Those of the app itself. They come first on the page. */
const OWN: Record<string, Declared> = {
  openFilesIn: {
    type: 'string',
    default: '',
    description: 'Which app opens a file that you click in a chat.',
    enum: Object.keys(EDITORS),
    enumDescriptions: Object.values(EDITORS).map((e) => e.label),
  },
  updates: {
    type: 'boolean',
    default: true,
    description: 'Look for a new version of Antiphon at GitHub every few hours, and load it. It is used once you restart Antiphon. “Check for Updates…” in the menu Antiphon does it now.',
  },
  layout: {
    type: 'string',
    default: 'side',
    description: 'How the window shows your chats. The button at the top right changes it too.',
    enum: ['side', 'tabs', 'wall', 'read'],
    enumDescriptions: ['Side bar: a list of all chats and pages', 'Tabs: the chats in a row at the top', 'Wall: up to four chats at once', 'Reading: one chat, and nothing around it'],
  },
  appearance: { type: 'string', default: 'system', description: 'Light or dark.', enum: ['system', 'light', 'dark'], enumDescriptions: ['As the Mac', 'Light', 'Dark'] },
  style: {
    type: 'string',
    default: 'choirs',
    description:
      'In “Two choirs”, your chats are singers on the night side, and you stand on the day side. In “Choir walk” they stand at a road that is drawn by hand, and you walk to them. In “Ink walk” your chats are houses at that road, all in one ink.',
    enum: ['choirs', 'walk', 'ink', 'plain'],
    enumDescriptions: ['Two choirs', 'Choir walk', 'Ink walk', 'Plain'],
  },
  colors: { type: 'string', default: 'paper', description: 'For the style “Two choirs”.', enum: Object.keys(COLORS), enumDescriptions: Object.values(COLORS) },
  walkColors: { type: 'string', default: 'violet', description: 'For the styles “Choir walk” and “Ink walk”.', enum: Object.keys(WALK_COLORS), enumDescriptions: Object.values(WALK_COLORS) },
  calm: {
    type: 'boolean',
    default: false,
    description:
      'No singers or houses above the chat, and nothing that moves by itself but the lines to what works in a workflow and on Home. “Choir walk” then also writes with the font of the Mac. The eye at the top right changes it too.',
  },
  homeIn3d: {
    type: 'string',
    default: 'auto',
    description: 'The singers or the houses on Home in 3D. You can turn them, or go along the road. It uses more power, and rests after a few seconds.',
    enum: ['auto', '3d', 'still'],
    enumDescriptions: ['While the Mac has power from the wall', 'Always', 'Never: a drawing'],
  },
};

export class Settings {
  private readonly declared: Record<string, Declared>;

  /** `extension` = those of the extension, which work here too. */
  constructor(
    private readonly file: JsonFile<Record<string, unknown>>,
    extension: Record<string, Declared>,
  ) {
    const shared = Object.entries(extension).filter(([name]) => !LEFT_OUT.includes(name));
    this.declared = { ...OWN, ...Object.fromEntries(shared.map(([name, d]) => [name, name in USUAL ? { ...d, default: USUAL[name] } : d])) };
  }

  /** All of them, with the usual value where the user chose none. */
  get all(): Record<string, unknown> {
    const chosen = this.file.now;
    return Object.fromEntries(Object.entries(this.declared).map(([name, d]) => [name, fits(chosen[name], d) ? chosen[name] : d.default]));
  }

  get style(): Style {
    const { style, colors, walkColors, calm, homeIn3d } = this.all;
    return { style, colors, walkColors, calm, scene: homeIn3d } as Style;
  }

  /** False if nothing is different then. Without a value, the usual one counts again. */
  set(name: string, value: unknown): boolean {
    const d = this.declared[name];
    if (!d) return false;
    if (value !== undefined && !fits(value, d)) throw new Error(`${name} can't be ${JSON.stringify(value)}`);
    const before = this.all[name];
    this.file.change({ [name]: value === d.default ? undefined : value });
    return this.all[name] !== before;
  }

  get items(): SettingItem[] {
    const { all } = this;
    return Object.entries(this.declared).map(([name, d]) => ({
      name,
      about: ABOUT[name] ?? d.description,
      type: d.enum ? 'choice' : d.type === 'boolean' ? 'switch' : d.type === 'number' ? 'number' : 'text',
      ...(d.enum && { choices: d.enum.map((value, i) => ({ value, label: d.enumDescriptions?.[i] || value || 'Usual' })) }),
      usual: d.default,
      value: all[name],
    }));
  }
}

function fits(value: unknown, d: Declared): boolean {
  if (typeof value !== d.type || (typeof value === 'number' && !Number.isFinite(value))) return false;
  return !d.enum || d.enum.includes(value as string);
}

/** From the package.json of the extension. */
export function declaredIn(manifest: unknown): Record<string, Declared> {
  const { contributes } = manifest as { contributes?: { configuration?: unknown } };
  const all = [contributes?.configuration].flat().flatMap((c) => (isObject(c) && isObject(c.properties) ? Object.entries(c.properties) : []));
  return Object.fromEntries(all.map(([name, d]) => [name.replace(/^antiphon\./, ''), d as Declared]));
}
