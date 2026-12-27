import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';
import { installedPlugins } from '@antiphon/core/agents/claude/plugins';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-test-'));
after(() => fs.rmSync(root, { recursive: true }));
const write = (file: string, data: unknown) => {
  const f = path.join(root, file);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(data));
};
write('market/plugins/a/.claude-plugin/plugin.json', { name: 'a' });
write('market/plugins/b/.claude-plugin/plugin.json', { name: 'b' });

test('installed plugins count only where they are turned on', () => {
  const install = (name: string, projectPath?: string) => [{ installPath: path.join(root, `market/plugins/${name}`), projectPath }];
  write('config/plugins/installed_plugins.json', { plugins: { 'a@m': install('a'), 'b@m': install('b', path.join(root, 'project')) } });
  write('config/settings.json', { enabledPlugins: { 'a@m': true } });
  write('project/.claude/settings.json', { enabledPlugins: { 'a@m': false, 'b@m': true } });
  const names = (cwd: string) => installedPlugins(path.join(root, 'config'), path.join(root, cwd)).map((p) => p.name);
  assert.deepEqual(names('elsewhere'), ['a']);
  assert.deepEqual(names('project'), ['b']);
});
