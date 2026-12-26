import * as vscode from 'vscode';
import type { Handlers } from '../hub/messages';
import type { Preferences, PreferencesApi } from './api';

const USUAL: Preferences = {
  look: 'map',
  agent: '',
  permissionMode: 'ask',
  sessionOnStart: 'ask',
  shareEditor: true,
  askAssistants: true,
  micMode: 'handsFree',
  replyMode: 'voice',
  bargeIn: true,
  voice: '',
  speechRate: 190,
  silenceSeconds: 2,
  language: 'auto',
  maxBackgroundRuns: 3,
  backgroundAgent: '',
  backgroundModel: '',
  schedules: false,
};
const KEYS = Object.keys(USUAL) as (keyof Preferences)[];

/** The Preferences page. What it changes counts for all projects, like in VS Code's own settings. */
export function preferencesHandlers(): Handlers<PreferencesApi> {
  const settings = () => vscode.workspace.getConfiguration('antiphon');
  return {
    'preferences.read': () => Object.fromEntries(KEYS.map((k) => [k, settings().get(k, USUAL[k])])) as unknown as Preferences,
    async 'preferences.set'(changed) {
      for (const [key, value] of Object.entries(changed)) {
        if (!Object.hasOwn(USUAL, key) || typeof value !== typeof USUAL[key as keyof Preferences]) throw new Error(`${key} can't be set to that`);
        if (typeof value === 'number' && !(value > 0 && Number.isFinite(value))) throw new Error('enter a number above 0');
        const at = settings().inspect(key);
        // One for this project would hide the change.
        const target = at?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
        await settings().update(key, value, target);
      }
    },
    'preferences.chooseVoice': () => void vscode.commands.executeCommand('antiphon.chooseVoice'),
    'preferences.openAll': () => void vscode.commands.executeCommand('workbench.action.openSettings', 'antiphon.'),
  };
}
