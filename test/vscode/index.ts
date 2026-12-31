import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { setHost } from '@antiphon/core/host';
import { vscodeHost } from '../../apps/vscode/src/vscodeHost';
import { diffReviewTests } from './diffReview';
import { agentFilesTests, extensionTests } from './extension';
import { pageCommentsTests } from './pageComments';
import { rewindTests } from './rewind';

export type Check = (ok: unknown, name: string, detail?: string) => void;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits until it is so, because a busy Mac can take longer than any time that is written here. The check after it says if it never was. */
export async function settled(isSo: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !isSo(); i++) await sleep(100);
}
/** Whoever publishes it. */
export const antiphon = () => vscode.extensions.all.find((e) => e.id.endsWith('.antiphon'))!;
export const noSecrets = { get: async () => undefined, store: async () => {}, delete: async () => {} };
export const workspace = process.env.TEST_WORKSPACE!;

/** VS Code calls this in its test window. */
export async function run(): Promise<void> {
  // The tests are a bundle of their own, next to the extension's, so they need one too.
  setHost(vscodeHost(noSecrets));
  const lines: string[] = [];
  // At once, so that it is known how far it came.
  const write = () => fs.writeFileSync(process.env.TEST_REPORT!, `${lines.join('\n')}\n`);
  const check: Check = (ok, name, detail = '') => {
    lines.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` ${detail}`}`);
    write();
  };
  for (const tests of [diffReviewTests, rewindTests, extensionTests, agentFilesTests, pageCommentsTests]) {
    try {
      await tests(check);
    } catch (err) {
      check(false, tests.name, (err as Error).stack);
    }
  }
  lines.push('DONE');
  write();
}
