// The page needs this too, so it must not import anything from Node.

/** What the Preferences page can change. Each is a setting of the extension in VS Code too. */
export interface Preferences {
  /** How Home looks, by the ID of a look. One that is not there (any more) becomes the usual one. */
  look: string;
  /** How workflows are changed: "cards" or "blocks". */
  workflowEditor: string;
  agent: string;
  permissionMode: string;
  sessionOnStart: string;
  shareEditor: boolean;
  /** The agent in the chat asks the user's assistants by itself. */
  memory: boolean;
  askAssistants: boolean;
  /** The agent in the chat can use a browser. */
  browser: boolean;
  /** A run that failed at a usage limit goes on by itself once that has reset. */
  resumeAfterLimit: boolean;
  micMode: string;
  replyMode: string;
  bargeIn: boolean;
  voice: string;
  speechRate: number;
  silenceSeconds: number;
  language: string;
  /** The language in which Antiphon is shown; "auto" = the one of the app. */
  displayLanguage: string;
  maxBackgroundRuns: number;
  /** Work in the background can get a git worktree of its own. */
  worktrees: boolean;
  /** With Auto, work goes to workflows in the background, and their results into the project. */
  orchestrator: boolean;
  /** Empty = the agent of the chat. */
  backgroundAgent: string;
  /** One of that agent's; empty = its usual one. */
  backgroundModel: string;
  /** The scheduler starts workflows and asks assistants at set times. Off until the user turns it on. */
  schedules: boolean;
  /** When the Mac doesn't go to sleep by itself: "off" = it does as ever, "workflows" = while one runs, "always" = while a project is open. */
  keepAwake: string;
  /** Where /newcode in the remote chat makes new projects. */
  projectsFolder: string;
}

export interface PreferencesApi {
  'preferences.read'(): Preferences;
  'preferences.set'(p: Partial<Preferences>): void;
  /** Lets the user listen to the voices and choose one. */
  'preferences.chooseVoice'(): void;
  /** Shows VS Code's own page where the user can trust the projects folder. Antiphon never does that itself. */
  'preferences.trustProjects'(): void;
  /** What the user allowed for the browser of the agents, and where they signed in there. Asks first. */
  'preferences.forgetBrowser'(): void;
  /** All settings of the extension, in VS Code. */
  'preferences.openAll'(): void;
}
