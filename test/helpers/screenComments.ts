import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import type { FromHelper, ToHelper } from '@antiphon/core/screen/commentHelper';

type Done = Extract<FromHelper, { event: 'done' }>;

/** One of each message, which the tests of the helper read too. */
export const MESSAGES = JSON.parse(fs.readFileSync(path.resolve('test/native/messages.json'), 'utf8')) as { toHelper: ToHelper[]; fromHelper: FromHelper[] };
export const DONE = MESSAGES.fromHelper.find((m): m is Done => m.event === 'done')!;
const { event: _, id: __, ...comments } = DONE;
/** Three comments and two crops. */
export const COMMENTS = comments;

const { event: _e, id: _i, ...several } = MESSAGES.fromHelper.filter((m): m is Done => m.event === 'done')[1];
/** Three moments sent as one message, with one comment each, and a crop for the first and the last. */
export const MOMENTS = several;

export const READY = { event: 'state', version: 3, can: ['text', 'rectangle'], problems: [] };
const FROZEN = MESSAGES.fromHelper.find((m) => m.event === 'frozen')!;

/** A folder as that of the app, with a stand-in for native/screen-comments. Without other answers, its user comments at once. */
export function screenHelper(t: TestContext, answers: Partial<Record<ToHelper['cmd'], unknown[]>> = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'comments-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const dir = path.join(root, 'dist');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'screen-comments');
  // The name of the real one says nothing of a language, so the file that node runs is another one.
  fs.copyFileSync(path.resolve('test/helpers/screenHelper.mjs'), path.join(dir, 'helper.mjs'));
  fs.writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, 'helper.mjs')}"\n`, { mode: 0o755 });
  const answer = (a: typeof answers) =>
    fs.writeFileSync(
      path.join(dir, 'answers.json'),
      JSON.stringify({
        check: [READY],
        freeze: [FROZEN, { ...DONE, id: 2, frozen: true }, { event: 'cancelled', id: 2 }],
        live: [{ event: 'live', id: 1 }],
        cancel: [{ event: 'cancelled', id: 1 }],
        ...a,
      }),
    );
  answer(answers);
  return {
    root,
    command: [file],
    answer,
    heard: (): (ToHelper | 'end')[] => {
      const at = path.join(dir, 'heard');
      // Without what comes after the last end of a line, because that is still being written.
      const lines = fs.existsSync(at) ? fs.readFileSync(at, 'utf8').split('\n').slice(0, -1) : [];
      return lines.map((l) => JSON.parse(l) as ToHelper | 'end');
    },
    /** Says this now, as when the user does something. */
    say(...lines: object[]) {
      // In one step, or it could read half of it.
      fs.writeFileSync(path.join(dir, 'now'), JSON.stringify(lines));
      fs.renameSync(path.join(dir, 'now'), path.join(dir, 'later'));
    },
  };
}
