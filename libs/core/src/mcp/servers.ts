import * as path from 'node:path';
import { agentsCall, BUILT_IN_SERVERS, wordsOf, type McpServer, type McpServerInfo } from '@antiphon/shared/mcp/api';
import { isServerName } from '@antiphon/shared/workflows/edit';
import type { McpEntry } from '../agents/common/agent';
import { removeApp, usableApps, type UsableApp } from '../apps/apps';
import { appServers } from '../apps/serve';
import { toolEnv } from '../config';
import { appName, host } from '../host';
import { readJson, sharedDir, writeJson } from '../live/files';
import { errMessage } from '../util';
import { visible } from '../workflows/hookPermits';
import { toolsOf } from './connect';

/**
 * The MCP servers that workflows can give to their agents. The user sets each up once on this Mac, and every agent gets it
 * from Antiphon when its conversation starts, so nothing is written into the settings of an agent.
 */
const file = () => sharedDir('mcp.json');
/** What the user allowed, by the text of the command. With the secrets, as an agent could write into a file. */
const ALLOWED = 'mcp.allowed';
const MOST = 200;
const secretOf = (server: string, key: string) => `mcp.${server}.${key}`;

function own(): McpServer[] {
  const list = readJson<unknown>(file());
  return Array.isArray(list) ? list.filter((s) => !problemOf(s)) : [];
}

/** What is wrong with it, for the user. Also for a file that anything may have written. */
function problemOf(s: Partial<McpServer> | undefined): string | undefined {
  if (typeof s?.name !== 'string' || !isServerName(s.name)) return 'give it a name of lower case letters, digits and dashes, up to 24 in all';
  const words = typeof s.command === 'string' && !/[\r\n]/.test(s.command) ? wordsOf(s.command) : undefined;
  if (!words?.length) return 'give the command that starts it, on one line';
  // Another project can have another program there.
  if (words[0].includes('/') && !path.isAbsolute(words[0])) return 'begin the command with the name of a program, or with its whole path';
  if (!Array.isArray(s.keys) || s.keys.some((k) => typeof k !== 'string' || !/^[A-Za-z_]\w*$/.test(k))) return 'the names of its keys can have letters, digits and _';
  return undefined;
}

const find = (name: string): McpServer | undefined => [...own(), ...BUILT_IN_SERVERS].find((s) => s.name === name);

const findApp = (name: string): UsableApp | undefined => usableApps().find((a) => a.name === name);
/** As it is among what the user allowed. No command looks like this. */
const permitOf = (app: UsableApp) => `app ${app.id}`;

/** Without the apps. */
export const serverNames = (): string[] => [...new Set([...own(), ...BUILT_IN_SERVERS].map((s) => s.name))];
export const knownServers = (): string[] => [...new Set([...serverNames(), ...usableApps().map((a) => a.name)])];

async function allowed(): Promise<string[]> {
  try {
    const list: unknown = JSON.parse((await host().secrets.get(ALLOWED)) ?? '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function listServers(): Promise<McpServerInfo[]> {
  const [mine, ok] = [own(), await allowed()];
  const others = BUILT_IN_SERVERS.filter((b) => !mine.some((s) => s.name === b.name));
  const servers = [...mine.map((s) => ({ ...s, builtIn: false })), ...others.map((s) => ({ ...s, builtIn: true }))].map((s) => ({ ...s, allowed: ok.includes(s.command) }));
  return [...servers, ...usableApps().map((a) => ({ name: a.name, command: '', keys: [], about: `Uses the app ${a.title}`, app: a.title, builtIn: false, allowed: ok.includes(permitOf(a)) }))];
}

export function saveServer({ name, command, keys }: McpServer): void {
  const server = { name, command: typeof command === 'string' ? command.trim() : command, keys };
  const problem = problemOf(server);
  if (problem) throw new Error(problem);
  if (findApp(name)) throw new Error(`an app has the name ${name} already`);
  writeJson(file(), [...own().filter((s) => s.name !== name), server]);
}

export async function removeServer(name: string): Promise<void> {
  const app = findApp(name);
  if (app) {
    removeApp(name);
    // Added again, it is asked about again.
    if (!usableApps().some((a) => a.id === app.id)) await host().secrets.store(ALLOWED, JSON.stringify((await allowed()).filter((x) => x !== permitOf(app))));
    return;
  }
  const gone = own().find((s) => s.name === name);
  writeJson(
    file(),
    own().filter((s) => s.name !== name),
  );
  for (const key of gone?.keys ?? []) await host().secrets.delete(secretOf(name, key));
}

/** One question after the other, so that two chats with the same workflow ask only once. */
let last: Promise<unknown> = Promise.resolve();

/** Asks for what isn't allowed yet, and then for keys that are missing. Throws if the user doesn't want it. */
export function allowServers(names: string[]): Promise<void> {
  const now = last.then(async () => {
    for (const app of names.flatMap((name) => findApp(name) ?? [])) await allowApp(app);
    const servers = names.filter((name) => !findApp(name)).map((name) => find(name) ?? missing(name));
    const known = await allowed();
    const fresh = [...new Map(servers.filter((s) => !known.includes(s.command)).map((s) => [s.command, s])).values()];
    if (fresh.length) {
      const one = fresh.length === 1;
      const text = `Let workflows start ${one ? `the MCP server ${fresh[0].name}` : 'these MCP servers'}?`;
      const detail = `${fresh.map((s) => (one ? visible(s.command) : `${s.name}: ${visible(s.command)}`)).join('\n')}\n\n${appName()} gives ${one ? 'it' : 'them'} to the agents of workflows that name ${one ? 'it' : 'them'}, in every project, and doesn't ask again. The ${one ? 'command runs' : 'commands run'} on this Mac with all your rights. Allow only what you know.`;
      if ((await host().ask('warning', { text, detail }, 'Allow')) !== 'Allow') throw new Error(`you didn't allow the MCP server${one ? '' : 's'} ${fresh.map((s) => s.name).join(', ')}`);
      await host().secrets.store(ALLOWED, JSON.stringify([...known, ...fresh.map((s) => s.command)].slice(-MOST)));
    }
    for (const s of servers) for (const key of s.keys) if (!(await host().secrets.get(secretOf(s.name, key)))) await askKey(s.name, key);
  });
  last = now.catch(() => {});
  return now;
}

async function allowApp(app: UsableApp): Promise<void> {
  const known = await allowed();
  if (known.includes(permitOf(app))) return;
  const detail =
    `Agents of workflows that name it can then open ${app.title}, read all that its windows show, and click and type there, in every project, also while you are away. ${appName()} doesn't ask again. ` +
    `They see what you have there yourself, such as earlier chats, and what they type goes to the maker of ${app.title}. Some services don't allow that their app is used by a program: look at their terms.`;
  if ((await host().ask('warning', { text: `Let agents use ${app.title}?`, detail }, 'Allow')) !== 'Allow') throw new Error(`you didn't allow the app ${app.title}`);
  await host().secrets.store(ALLOWED, JSON.stringify([...known, permitOf(app)].slice(-MOST)));
}

/** Asks for all of them again. One that the user leaves empty stays as it was. */
export async function askKeys({ name, keys }: McpServer): Promise<void> {
  for (const key of keys) await askKey(name, key, !!(await host().secrets.get(secretOf(name, key))));
}

async function askKey(server: string, key: string, isThere = false): Promise<void> {
  const value = await host().askSecret({
    title: `MCP server ${server}`,
    prompt: isThere ? `What is ${key} now? Cancel to keep the one you gave.` : `What is ${key}? It is kept in the Keychain.`,
    placeHolder: key,
    problem: (text) => (text.trim() ? undefined : 'Paste it here'),
  });
  if (value?.trim()) await host().secrets.store(secretOf(server, key), value.trim());
  else if (!isThere) throw new Error(`the MCP server ${server} needs ${key}`);
}

function missing(name: string): never {
  throw new Error(`the MCP server ${name} isn't set up on this Mac. Add it in the editor of the workflow`);
}

async function entryOf(name: string): Promise<McpEntry> {
  const s = find(name) ?? missing(name);
  const [command, ...args] = wordsOf(s.command)!;
  // An agent may start it without what the user's shell knows.
  const env: Record<string, string> = { PATH: toolEnv().PATH! };
  for (const key of s.keys) env[key] = (await host().secrets.get(secretOf(name, key))) ?? '';
  return { name: agentsCall(name), command, args, env };
}

/** Those that worked, so that not every conversation starts them once more. */
const tried = new Map<string, Promise<string[]>>();

function tryOut(name: string, entry: McpEntry, cwd: string, again = false): Promise<string[]> {
  const key = JSON.stringify([entry, cwd]);
  if (again) tried.delete(key);
  const known = tried.get(key);
  if (known) return known;
  const now = toolsOf(entry, cwd).catch((err) => {
    tried.delete(key);
    throw new Error(`the MCP server ${name} doesn't start: ${errMessage(err)}`);
  });
  tried.set(key, now);
  return now;
}

export async function testServer(name: string, cwd: string): Promise<string[]> {
  await allowServers([name]);
  const app = findApp(name);
  if (app) return appServers().test(app);
  return tryOut(name, await entryOf(name), cwd, true);
}

/** For the agents of a workflow, once the user allowed them and each was seen to work. Throws if one can't be had. */
export async function readyServers(names: string[], cwd: string): Promise<McpEntry[]> {
  if (!names.length) return [];
  await allowServers(names);
  return Promise.all(
    names.map(async (name) => {
      const app = findApp(name);
      if (app)
        return appServers()
          .ready(app)
          .catch((err) => {
            throw new Error(`the app ${app.title} can't be used: ${errMessage(err)}`);
          });
      const entry = await entryOf(name);
      await tryOut(name, entry, cwd);
      return entry;
    }),
  );
}
