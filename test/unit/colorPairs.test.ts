import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

test('colors: the script writes no file if a text of a pair would be hard to read', (t) => {
  // The script runs only when it is started by the real path of its file.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'colors-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folders = ['scripts', 'apps/desktop/styles', 'libs/ui/src/choirs'];
  for (const folder of folders) fs.mkdirSync(path.join(dir, folder), { recursive: true });
  const script = path.join(dir, 'scripts/colorPairs.mjs');
  const run = (code: string) => {
    fs.writeFileSync(script, code);
    return spawnSync(process.execPath, [script], { encoding: 'utf8' });
  };
  const written = () =>
    folders
      .slice(1)
      .flatMap((folder) => fs.readdirSync(path.join(dir, folder)))
      .sort();
  const code = fs.readFileSync('scripts/colorPairs.mjs', 'utf8');
  // "Cocoa and sky" with a day color that is too dark to write with at night.
  const dark = code.replace("day: '#97d6fb'", "day: '#3a3a3a'");
  assert.notEqual(dark, code);
  const refused = run(dark);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /sky, light: red on side has a contrast of [\d.]+, and needs 4\.5/);
  assert.deepEqual(written(), []);
  // As it is, it writes them all.
  assert.equal(run(code).status, 0);
  assert.deepEqual(written(), ['choirs-colors.css', 'paper.css', 'walk-colors.css']);
});
