import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { errMessage } from '../../util';

export type AgentSdk = typeof import('@anthropic-ai/claude-agent-sdk');

/**
 * Anthropic's Agent SDK. Anthropic keeps all rights to it, so it is not in the package: the user gets it
 * from npm the first time they use Claude. The same version as in package-lock.json; a test compares them.
 */
export const SDK = {
  version: '0.3.355',
  /** npm's own check sum. Anything else is thrown away before it is unpacked. */
  integrity: 'sha512-17eq37sz6AMnrKjmIcFA840LZX6lUFTYk2NGNtoKPH9zwTeKXs7GkROWNV7lpC8ipIfGERQ/ZhNA8YwKsyfyxQ==',
};
const URL = `https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-${SDK.version}.tgz`;
const MINUTES = 3;

/** Only there with F5, and in tests. */
const OURS = path.join(__dirname, '..', 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
const cache = () => path.join(process.env.ANTIPHON_CACHE || path.join(os.homedir(), '.cache', 'antiphon'), 'claude-agent-sdk');
const main = (dir: string) => path.join(dir, 'sdk.mjs');

export interface SdkSource {
  /** Where it is if it needn't be downloaded. */
  ours?: string;
  cache: string;
  integrity: string;
  download(): Promise<Uint8Array>;
}

/** Its main file, downloaded if it isn't there yet. */
export async function sdkFile(from: SdkSource): Promise<string> {
  if (from.ours && fs.existsSync(main(from.ours))) return main(from.ours);
  const dir = path.join(from.cache, SDK.version);
  if (fs.existsSync(main(dir))) return main(dir);
  try {
    const packed = await from.download();
    if (`sha512-${createHash('sha512').update(packed).digest('base64')}` !== from.integrity) throw new Error('what arrived is not the file that was expected');
    fs.mkdirSync(from.cache, { recursive: true });
    const parts = fs.mkdtempSync(path.join(from.cache, 'new-'));
    try {
      const file = path.join(parts, 'sdk.tgz');
      fs.writeFileSync(file, packed);
      const unpacked = path.join(parts, 'sdk');
      fs.mkdirSync(unpacked);
      await promisify(execFile)('tar', ['-xzf', file, '-C', unpacked, '--strip-components=1']);
      if (!fs.existsSync(main(unpacked))) throw new Error('its main file is missing');
      try {
        // In one step, so that nobody finds half of it.
        fs.renameSync(unpacked, dir);
      } catch (err) {
        // Another window was faster.
        if (!fs.existsSync(main(dir))) throw err;
      }
    } finally {
      fs.rmSync(parts, { recursive: true, force: true });
    }
  } catch (err) {
    throw new Error(`Claude needs Anthropic's Agent SDK, which couldn't be downloaded from npm: ${reason(err)}. Check your internet connection and try again`);
  }
  // Those of earlier versions of Antiphon.
  for (const name of fs.readdirSync(from.cache)) if (/^\d/.test(name) && name !== SDK.version) fs.rmSync(path.join(from.cache, name), { recursive: true, force: true });
  return main(dir);
}

/** fetch only says "fetch failed", and keeps the reason in `cause`. */
const reason = (err: unknown) => errMessage((err as { cause?: unknown })?.cause ?? err);

async function download(): Promise<Uint8Array> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Antiphon: getting Anthropic's Agent SDK from npm (only once)…" }, async () => {
    const answer = await fetch(URL, { signal: AbortSignal.timeout(MINUTES * 60_000) });
    if (!answer.ok) throw new Error(`npm answered ${answer.status}`);
    return new Uint8Array(await answer.arrayBuffer());
  });
}

let found: Promise<string> | undefined;

/** Where the SDK is, for a process of its own. */
export function sdkPath(): Promise<string> {
  return (found ??= sdkFile({ ours: OURS, cache: cache(), integrity: SDK.integrity, download }).catch((err) => {
    found = undefined; // the next try may work
    throw err;
  }));
}

/** It is an ES module, so it can't be loaded with require(). */
export const loadSdk = async (): Promise<AgentSdk> => import(pathToFileURL(await sdkPath()).href);
