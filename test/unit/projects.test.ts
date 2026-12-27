import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { isProjectName, isSameFolder, makeProject, projectsFolder } from '@antiphon/core/projects';
import { preferencesHandlers } from '../../apps/vscode/src/preferences/handlers';
import * as vscode from 'vscode';

const tmp = (t: TestContext) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'projects-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('projects: the folder for them is ~/workspace, or a whole path', () => {
  assert.equal(projectsFolder(''), path.join(os.homedir(), 'workspace'));
  assert.equal(projectsFolder(' ~/code/ '), path.join(os.homedir(), 'code'));
  assert.equal(projectsFolder('/Volumes/Big/code'), '/Volumes/Big/code');
  assert.throws(() => projectsFolder('code'), /has to be a whole path/);
  assert.throws(() => projectsFolder('../code'), /has to be a whole path/);
  for (const odd of [null, undefined, 3, {}]) assert.throws(() => projectsFolder(odd), /has to be a whole path/, 'written by hand in settings.json');
});

test('projects: a name can’t mean another place', (t) => {
  for (const name of ['shop', 'my-shop', 'My_Shop.2', '3d', 'a..b']) assert.ok(isProjectName(name), name);
  const dir = path.join(tmp(t), 'workspace');
  for (const name of ['', '.', '..', '../x', '/etc', 'a/b', 'a\\b', '~', '.git', '-rf', 'a b', 'a\nb', 'x.code-workspace', 'a'.repeat(101)]) {
    assert.ok(!isProjectName(name), name);
    assert.throws(() => makeProject(dir, name), /can't be the name of a project/);
  }
  assert.ok(!fs.existsSync(dir), 'nothing was made for them');
});

test('projects: a new one is made, and one that is there stays as it is', (t) => {
  const dir = path.join(tmp(t), 'not', 'there', 'yet');
  assert.deepEqual(makeProject(dir, 'shop'), { folder: path.join(dir, 'shop'), isNew: true });
  fs.writeFileSync(path.join(dir, 'shop', 'a.txt'), 'mine');
  const before = fs.statSync(path.join(dir, 'shop')).mtimeMs;
  assert.deepEqual(makeProject(dir, 'shop'), { folder: path.join(dir, 'shop'), isNew: false });
  assert.deepEqual([fs.readdirSync(path.join(dir, 'shop')), fs.statSync(path.join(dir, 'shop')).mtimeMs], [['a.txt'], before]);
});

test('projects: a file, or a link that leads out of the folder, is refused', (t) => {
  const root = tmp(t);
  const dir = path.join(root, 'workspace');
  fs.mkdirSync(path.join(root, 'secret'));
  fs.mkdirSync(path.join(root, 'workspace-2'));
  fs.mkdirSync(path.join(dir, 'real'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'file'), 'x');
  fs.symlinkSync(path.join(root, 'secret'), path.join(dir, 'out'));
  fs.symlinkSync(path.join(root, 'workspace-2'), path.join(dir, 'near'));
  fs.symlinkSync(dir, path.join(dir, 'self'));
  fs.symlinkSync(path.join(root, 'nowhere'), path.join(dir, 'broken'));
  fs.symlinkSync('real', path.join(dir, 'other-name'));
  assert.throws(() => makeProject(dir, 'file'), /is there already and is not a folder/);
  assert.throws(() => makeProject(dir, 'broken'), /is not a folder/);
  for (const name of ['out', 'near', 'self']) assert.throws(() => makeProject(dir, name), /is a link to a folder outside of/, name);
  assert.equal(makeProject(dir, 'other-name').isNew, false, 'one that stays in there is fine');
  assert.equal(fs.readFileSync(path.join(dir, 'file'), 'utf8'), 'x');

  // The folder itself may be a link: the user chose it.
  fs.symlinkSync(dir, path.join(root, 'link'));
  assert.equal(makeProject(path.join(root, 'link'), 'real').folder, path.join(root, 'link', 'real'), 'with the path that the user knows and trusts');
  assert.ok(isSameFolder(path.join(root, 'link', 'real'), path.join(dir, 'real')));
  assert.ok(!isSameFolder('', ''), 'a window without a folder');
  assert.ok(!isSameFolder(path.join(dir, 'gone'), path.join(dir, 'real')));
});

test('projects: a folder for them that can’t be used says so in plain words', (t) => {
  const root = tmp(t);
  fs.writeFileSync(path.join(root, 'file'), 'x');
  fs.symlinkSync(path.join(root, 'circle'), path.join(root, 'circle'));
  for (const bad of ['file', 'circle', 'file/below'])
    assert.throws(() => makeProject(path.join(root, bad), 'shop'), /, the folder for new projects, can't be made \(.*\)\. Choose another one under Preferences/, bad);
  fs.mkdirSync(path.join(root, 'ok'));
  fs.symlinkSync(path.join(root, 'ok', 'loop'), path.join(root, 'ok', 'loop'));
  assert.throws(() => makeProject(path.join(root, 'ok'), 'loop'), /is there already and is not a folder/);
  assert.equal(makeProject('/', 'usr').isNew, false, 'the whole disk is an odd choice, but no error');
});

test('projects: on a disk that ignores capitals, the name on the disk counts', (t) => {
  const dir = tmp(t);
  fs.mkdirSync(path.join(dir, 'shop'));
  // As macOS does it. Linux would make a second folder.
  const real = process.getBuiltinModule('fs');
  const make = real.mkdirSync;
  t.mock.method(real, 'mkdirSync', ((p: string, o: any) => {
    if (!o && fs.readdirSync(path.dirname(p)).some((n) => n.toLowerCase() === path.basename(p).toLowerCase())) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
    return make(p, o);
  }) as typeof fs.mkdirSync);
  assert.deepEqual(makeProject(dir, 'Shop'), { folder: path.join(dir, 'shop'), isNew: false });
});

test('projects: Preferences takes only a whole path, and the button only opens VS Code’s own page for trust', async (t) => {
  const code = vscode as any;
  const [config, run] = [code.workspace.getConfiguration, code.commands.executeCommand];
  t.after(() => ((code.workspace.getConfiguration = config), (code.commands.executeCommand = run)));
  const dir = path.join(tmp(t), 'code');
  const written: unknown[] = [];
  const ran: unknown[][] = [];
  code.workspace.getConfiguration = () => ({
    get: (k: string, usual: unknown) => (k === 'projectsFolder' ? dir : usual),
    inspect: () => ({}),
    update: async (...x: unknown[]) => void written.push(x.slice(0, 2)),
  });
  code.commands.executeCommand = async (...x: unknown[]) => void ran.push(x);
  const h = preferencesHandlers();
  await assert.rejects(async () => h['preferences.set']({ projectsFolder: 'code' }), /whole path/);
  assert.deepEqual(written, []);
  await h['preferences.set']({ projectsFolder: '~/code' });
  assert.deepEqual(written, [['projectsFolder', '~/code']]);
  await h['preferences.trustProjects']();
  assert.ok(fs.statSync(dir).isDirectory(), 'it can only be chosen on that page if it exists');
  assert.deepEqual([ran, written.length], [[['workbench.trust.manage']], 1], 'no setting of VS Code is changed');
});
