import * as fs from 'node:fs';
import * as path from 'node:path';

/** Makes `dir` a plugin that was installed with /plugin and is turned on. */
export function installPlugin(configDir: string, name: string, dir: string): void {
  const update = (file: string, change: (data: any) => void) => {
    const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    change(data);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  };
  update(path.join(dir, '.claude-plugin/plugin.json'), (d) => (d.name = name));
  update(path.join(configDir, 'settings.json'), (d) => ((d.enabledPlugins ??= {})[`${name}@test`] = true));
  update(path.join(configDir, 'plugins/installed_plugins.json'), (d) => ((d.plugins ??= {})[`${name}@test`] = [{ scope: 'user', installPath: dir }]));
}
