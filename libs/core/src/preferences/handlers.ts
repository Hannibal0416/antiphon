import type { Handlers } from '@antiphon/shared/hub/messages';
import { forgetBrowser } from '../browser/forget';
import { host } from '../host';
import { makeProjectsFolder, PROJECTS_FOLDER, projectsFolder } from '../projects';
import type { Preferences, PreferencesApi } from '@antiphon/shared/preferences/api';

const USUAL: Preferences = {
  look: 'map',
  workflowEditor: 'blocks',
  agent: '',
  permissionMode: 'ask',
  sessionOnStart: 'ask',
  shareEditor: true,
  memory: true,
  askAssistants: true,
  browser: true,
  resumeAfterLimit: true,
  micMode: 'handsFree',
  replyMode: 'voice',
  bargeIn: true,
  voice: '',
  speechRate: 190,
  silenceSeconds: 2,
  language: 'auto',
  displayLanguage: 'auto',
  maxBackgroundRuns: 3,
  worktrees: true,
  orchestrator: true,
  backgroundAgent: '',
  backgroundModel: '',
  schedules: false,
  keepAwake: 'off',
  projectsFolder: PROJECTS_FOLDER,
};
const KEYS = Object.keys(USUAL) as (keyof Preferences)[];

/** The Preferences page. What it changes counts for all projects, like in VS Code's own settings. */
export function preferencesHandlers(): Handlers<PreferencesApi> {
  const settings = () => host().settings('antiphon');
  return {
    'preferences.read': () => Object.fromEntries(KEYS.map((k) => [k, settings().get(k, USUAL[k])])) as unknown as Preferences,
    async 'preferences.set'(changed) {
      for (const [key, value] of Object.entries(changed)) {
        if (!Object.hasOwn(USUAL, key) || typeof value !== typeof USUAL[key as keyof Preferences]) throw new Error(`${key} can't be set to that`);
        if (typeof value === 'number' && !(value > 0 && Number.isFinite(value))) throw new Error('enter a number above 0');
        if (key === 'projectsFolder') projectsFolder(value);
        await host().saveSetting(key, value, true);
      }
    },
    'preferences.chooseVoice': () => void host().run('antiphon.chooseVoice'),
    async 'preferences.trustProjects'() {
      // It can only be chosen there if it exists.
      makeProjectsFolder(projectsFolder(settings().get('projectsFolder', PROJECTS_FOLDER)));
      await host().run('trustFolders');
    },
    async 'preferences.forgetBrowser'() {
      const text = 'Forget the websites and sign-ins of the agents’ browser?';
      const detail = 'Agents ask about each website again, and are signed in nowhere. Your own browser stays as it is.';
      if ((await host().ask('warning', { text, detail }, 'Forget')) !== 'Forget') return;
      await forgetBrowser();
    },
    'preferences.openAll': () => void host().run('openSettings'),
  };
}
