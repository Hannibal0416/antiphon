import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { toolEnv } from '../../config';

/**
 * The Claude Code that the user installed. The Agent SDK brings one along, but Anthropic keeps
 * all rights to that program, so it is left out of the package (.vscodeignore) and never used, even with F5.
 */
export function findClaude(claudePath: string, PATH = toolEnv().PATH ?? ''): string | undefined {
  if (claudePath) return claudePath;
  // Anthropic's installer puts it in ~/.local/bin, which VS Code doesn't always have on its PATH.
  const folders = [...PATH.split(':').filter(Boolean), path.join(os.homedir(), '.local/bin')];
  return folders.map((folder) => path.join(folder, 'claude')).find(canRun);
}

function canRun(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Without a path the SDK would look for its own. */
export function installedClaude(claudePath: string): string {
  const found = findClaude(claudePath);
  if (!found) throw new Error('Claude Code is not installed. Click Claude in the upper left of the chat and choose Accounts');
  return found;
}
