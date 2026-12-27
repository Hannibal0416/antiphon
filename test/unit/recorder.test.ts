import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Recorder } from '@antiphon/core/voice/recorder';
import { until } from '../helpers/window';

/** One that has ended can still be in the list, until somebody has asked for its result. */
const isThere = (pid: number) => /^[^Z\s]/.test(spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim());

test('a recording ends with the program that wanted it, also if that is killed', async (t) => {
  // Below, this file is started once more, as the program that is killed.
  if (process.env.RECORDS) return void (await new Recorder().record({ manual: true, wanted: () => true }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const before = process.env.PATH;
  t.after(() => void (process.env.PATH = before));
  fs.writeFileSync(path.join(dir, 'rec'), `#!/bin/sh\necho $$ > "${dir}/pid"\nexec sleep 30\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${before}`;
  const pidOf = async () => {
    await until(() => fs.existsSync(path.join(dir, 'pid')) && fs.readFileSync(path.join(dir, 'pid'), 'utf8').trim(), 'the recording');
    const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
    fs.rmSync(path.join(dir, 'pid'));
    return pid;
  };
  // As usual.
  const recorder = new Recorder();
  t.after(() => recorder.dispose());
  const said = recorder.record({ manual: true, wanted: () => true });
  const first = await pidOf();
  recorder.cancel();
  assert.equal(await said, null);
  assert.ok(!isThere(first));

  const child = spawn(process.execPath, ['--test-name-pattern=a recording ends', process.argv[1]], {
    env: { ...process.env, RECORDS: '1', NODE_TEST_CONTEXT: undefined },
    stdio: 'ignore',
  });
  const pid = await pidOf();
  assert.ok(isThere(pid));
  child.kill('SIGKILL');
  await until(() => !isThere(pid), 'the end of it');
});
