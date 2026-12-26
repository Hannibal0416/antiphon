import * as vscode from 'vscode';
import { claudeEnv } from '../../config';

/** Set by esbuild.mjs. */
declare const ANTIPHON_PUBLIC: boolean | undefined;

/**
 * Anthropic doesn't let other products offer signing in with a Claude plan without its approval. So the version
 * for others takes only what is paid by use: an API key, or a cloud provider. One's own build also takes a plan.
 */
export const PLAN_ALLOWED = typeof ANTIPHON_PUBLIC === 'undefined' || !ANTIPHON_PUBLIC;
export const NO_PLAN =
  'Antiphon can use Claude only with an API key or a cloud provider such as Bedrock, because Anthropic lets other products use a Claude plan only with its approval. Copilot, Codex, Antigravity and Grok work with their plans.';

const SECRET = 'antiphon.claudeKey';
/** The Keychain can wait for the user's password; Claude may be needed before that. */
const WAIT_MS = 5_000;

type Secrets = Pick<vscode.SecretStorage, 'get' | 'store' | 'delete'>;
let secrets: Secrets | undefined;
let key: string | undefined;
let loaded: Promise<void> = Promise.resolve();

/** The user's key, which VS Code keeps in the Keychain. No page of the extension ever gets it. */
export function loadKey(from: Secrets): Promise<void> {
  secrets = from;
  return (loaded = Promise.resolve(from.get(SECRET)).then(
    (saved) => void (key = saved || undefined),
    () => {}, // then it is as if there were none, which the Accounts page shows
  ));
}

export async function askForKey(): Promise<void> {
  const typed = await vscode.window.showInputBox({
    title: 'Claude API key',
    prompt: 'From platform.claude.com, under API keys. You pay Anthropic for what you use. VS Code keeps the key in the macOS Keychain.',
    placeHolder: 'sk-ant-…',
    password: true,
    ignoreFocusOut: true, // the user copies it from the browser
    validateInput: (text) => (!text.trim() || isKey(text) ? undefined : 'An API key begins with sk-ant-api'),
  });
  if (typed && isKey(typed)) await saveKey(typed.trim());
}
/** Not a token of a plan, which begins with sk-ant-oat. */
const isKey = (text: string) => /^sk-ant-api[\w-]+$/.test(text.trim());

export async function saveKey(now: string | undefined): Promise<void> {
  if (!secrets) throw new Error('VS Code has not opened its storage yet. Try again');
  try {
    await (now ? secrets.store(SECRET, now) : secrets.delete(SECRET));
  } catch (err) {
    void vscode.window.showErrorMessage(`The API key was not ${now ? 'saved' : 'removed'}: ${(err as Error).message}`);
    return;
  }
  key = now;
}

/** The end of it, to tell keys apart. Undefined if there is none. */
export const keyEnd = (): string | undefined => key?.slice(-4);

/** What outranks a key, or sends it somewhere else than to Anthropic. */
const RIVALS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

/** The environment for a Claude that answers, with the user's key if there is one. Undefined = VS Code's own. */
export async function signedInEnv(configDir: string): Promise<NodeJS.ProcessEnv | undefined> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([loaded, new Promise((r) => (timer = setTimeout(r, WAIT_MS)))]);
  clearTimeout(timer);
  const env = claudeEnv(configDir);
  if (!key) return env;
  const own: NodeJS.ProcessEnv = { ...(env ?? process.env), ANTHROPIC_API_KEY: key };
  for (const name of RIVALS) delete own[name];
  return own;
}

export interface UsedAccount {
  apiKeySource?: string;
  tokenSource?: string;
  apiProvider?: string;
}

/** Whether Claude is really paid by use. A key that is set doesn't always count, so the running Claude is asked. */
export function isPaidByUse({ apiKeySource, tokenSource, apiProvider }: UsedAccount): boolean {
  const otherProvider = !!apiProvider && apiProvider !== 'firstParty';
  return otherProvider || (!!apiKeySource && apiKeySource !== 'none' && apiKeySource !== 'oauth') || tokenSource === 'ANTHROPIC_AUTH_TOKEN';
}

/** Before anything is sent. Throws if it would use a plan that it may not use. */
export async function checkAccount(claude: { accountInfo(): Promise<UsedAccount> }, planAllowed = PLAN_ALLOWED): Promise<void> {
  if (!planAllowed && !isPaidByUse(await claude.accountInfo())) throw new Error(`${NO_PLAN} Click Claude in the upper left of the chat and choose Accounts`);
}
