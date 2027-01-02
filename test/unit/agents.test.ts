import assert from 'node:assert/strict';
import { addField, AGENT_FIELDS, IGNORED_IN_PLUGINS, without } from '@antiphon/shared/library/fields';
import { readSettings } from '@antiphon/core/library/settingsText';
import { SharedMemory } from '@antiphon/core/memory/shared';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SignedInAgents } from '@antiphon/core/accounts/signedIn';
import { after, beforeEach, test } from 'node:test';
import * as vscode from 'vscode';
import { installPlugin } from '../helpers/plugin';
import type { AgentInfo, AgentSettings } from '@antiphon/shared/library/api';
import { copyPlaces, listCopies } from '@antiphon/core/library/copies';
import { agentsHandlers } from '@antiphon/core/library/handlers';
import { editableAgent, listAgents, readAgentFile, saveAgent, type Places } from '@antiphon/core/library/store';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-agents-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));
let root = '';
let places: Places;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(base, 't-'));
  places = { cwd: path.join(root, 'project'), configDir: path.join(root, 'config'), home: path.join(root, 'home') };
});

const at = (file: string) => path.join(root, file);
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true });
  fs.writeFileSync(at(file), text);
  return at(file);
};
const get = (file: string) => fs.readFileSync(at(file), 'utf8');
const agent = (name: string, more = '') => `---\nname: ${name}\ndescription: Does ${name}. Codename: V.\n${more}---\n\nYou are ${name}.\n`;
const settings = (a: Partial<AgentSettings> = {}): AgentSettings => ({
  ...{ name: 'fresh', description: 'Use it', model: '', effort: '', tools: undefined, skills: [], color: '', extra: '', prompt: 'Work.' },
  ...a,
});
const save = (a: AgentInfo, change: Partial<AgentSettings>, before?: AgentSettings) => saveAgent(places, { file: a.file, source: 'project', settings: { ...a, ...change }, before });
const only = (name: string) => listAgents(places).find((a) => a.name === name)!;

function plugins(): void {
  put('installed/agents/helper.md', agent('helper', 'hooks:\n  Stop: x\nmaxTurns: 3\n'));
  put('installed/agents/deep/spec.md', agent('spec'));
  installPlugin(at('config'), 'theirs', at('installed'));
}

test('lists agents of the project, the user and plugins; broken files do not stop it', () => {
  plugins();
  put('project/.claude/agents/sub/both.md', agent('both', 'model: inherit\neffort: high\ntools: "*"\nmemory: user\n'));
  put('project/.claude/agents/README.md', '# About these agents');
  put('project/.claude/agents/broken.md', '---\n: [\nmodel: haiku\n---\n');
  fs.writeFileSync(at('project/.claude/agents/bytes.md'), Buffer.from([0xff, 0xfe, 0x00]));
  fs.mkdirSync(at('project/.claude/agents/folder.md'));
  fs.symlinkSync(at('project/.claude/agents'), at('project/.claude/agents/round'));
  put('config/agents/both.md', agent('both'));
  const all = listAgents(places);
  assert.deepEqual(
    all.map((a) => [a.ref, a.source, a.editable, !!a.hidden, !!a.problem]),
    [
      ['broken', 'project', true, false, true],
      ['bytes', 'project', false, false, true],
      ['both', 'project', true, false, false],
      ['both', 'user', true, true, false],
      ['theirs:deep:spec', 'plugin', false, false, false],
      ['theirs:helper', 'plugin', false, false, false],
    ],
  );
  const both = all[2];
  assert.deepEqual([both.model, both.effort, both.tools, both.extra], ['', 'high', undefined, 'memory: user']);
  assert.equal(both.description, 'Does both. Codename: V.');
  assert.deepEqual(listAgents({ cwd: at('none'), configDir: at('none') }), []);
});

test('saving changes only what was changed, byte for byte', () => {
  const text = '\uFEFF---\n# note\nname: a\ndescription: Reads. Codename: V.\nmodel: inherit\neffort: 7\nhooks:\n  Stop:\n    - x: "y"\n---\nYou.\n\n---\nEnd  \n\n\n'.replace(/\n/g, '\r\n');
  const file = put('project/.claude/agents/a.md', text);
  fs.chmodSync(file, 0o600);
  save(only('a'), {});
  assert.equal(get('project/.claude/agents/a.md'), text);
  save(only('a'), { color: 'red' });
  assert.equal(get('project/.claude/agents/a.md'), text.replace('y"\r\n', 'y"\r\ncolor: red\r\n'));
  save(only('a'), { color: '', prompt: 'New\n\n' });
  assert.equal(get('project/.claude/agents/a.md'), text.replace(/You\.[\s\S]*End {2}/, 'New'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['a.md'], 'no temporary files stay');
});

test('changes made elsewhere stay, and are not overwritten', () => {
  const file = put('project/.claude/agents/a.md', agent('a', 'model: haiku\n'));
  const before = only('a');
  fs.writeFileSync(file, agent('a', 'model: opus\n'));
  assert.equal(save(before, { color: 'red' }, before).model, 'opus');
  assert.throws(() => save(before, { model: 'sonnet' }, before), /the model also changed in the file/);
  assert.equal(only('a').model, 'opus');
});

test('creates, renames, and never overwrites another agent', () => {
  const made = saveAgent(places, { source: 'user', settings: settings({ tools: ['Read', 'Bash(git log:*, git diff)'], effort: 'max' }) });
  assert.equal(made.file, at('home/.agents/agents/fresh.md'));
  assert.equal(get('home/.agents/agents/fresh.md'), '---\nname: fresh\ndescription: Use it\neffort: max\ntools: Read, Bash(git log:*, git diff)\n---\n\nWork.\n');
  assert.throws(() => saveAgent(places, { source: 'user', settings: settings() }), /already an agent called fresh/);
  put('home/.agents/agents/other.md', agent('else'));
  assert.throws(() => saveAgent(places, { source: 'user', settings: settings({ name: 'other' }) }), /already a file/);
  assert.throws(() => save(made, { name: 'other' }), /already a file/);
  assert.throws(() => save(made, { name: 'else' }), /already an agent/);
  assert.equal(get('home/.agents/agents/other.md'), agent('else'));
  assert.equal(save(made, { name: 'renamed' }).file, at('home/.agents/agents/renamed.md'));
  assert.equal(save(only('else'), { name: 'elsewhere' }).file, at('home/.agents/agents/other.md'), 'keeps a file name someone chose');
  assert.deepEqual(fs.readdirSync(at('home/.agents/agents')).sort(), ['other.md', 'renamed.md']);
  saveAgent(places, { source: 'project', settings: settings({ name: 'renamed' }) });
  assert.equal(listAgents(places).find((a) => a.source === 'user' && a.name === 'renamed')!.hidden, true);
});

test('refuses names and values that would not work', () => {
  for (const name of ['', 'A', '../x', 'a/b', 'a b', '-a', '.', 'a\nb']) {
    assert.throws(() => saveAgent(places, { source: 'project', settings: settings({ name }) }), /the name can only/, name);
  }
  assert.throws(() => saveAgent(places, { source: 'project', settings: settings({ description: ' ' }) }), /description/);
  assert.throws(() => saveAgent(places, { source: 'project', settings: settings({ tools: ['Bash(x', 'Read'] }) }), /tools can't be written/);
  assert.equal(fs.existsSync(at('project')), false);
});

test('only touches files in the agent folders', () => {
  const outside = put('outside/x.md', agent('x'));
  put('project/.claude/agents/a.md', agent('a'));
  fs.symlinkSync(outside, at('project/.claude/agents/link.md'));
  fs.symlinkSync(at('outside'), at('project/.claude/agents/linked'));
  const tries = [outside, at('project/.claude/agents') + '/../../../outside/x.md', at('project/.claude/agents/link.md'), at('project/.claude/agents/linked/x.md'), '.claude/agents/a.md'];
  for (const file of tries) {
    assert.throws(() => saveAgent(places, { file, source: 'project', settings: settings({ name: 'x' }) }), /no longer exists|read-only/, file);
    assert.throws(() => editableAgent(places, file), /no longer exists|read-only/, file);
  }
  assert.throws(() => saveAgent(places, { source: 'project', from: at('config/settings.json'), settings: settings() }), /to copy no longer exists/);
  assert.equal(get('outside/x.md'), agent('x'));
});

test('installed plugins are read-only, and a copy keeps the settings that worked', () => {
  plugins();
  assert.throws(() => save(only('helper'), { color: 'red' }), /read-only/);
  const copy = saveAgent(places, { source: 'project', from: only('helper').file, settings: { ...only('helper'), color: 'blue', extra: without(only('helper').extra, IGNORED_IN_PLUGINS) } });
  assert.deepEqual([copy.ref, copy.model, copy.color, copy.extra.split(':')[0]], ['helper', '', 'blue', 'maxTurns']);
});

test('the extension tells the others about changes, and deletes into the Trash', async () => {
  plugins();
  const said: string[] = [];
  const trashed: unknown[] = [];
  Object.assign(vscode.Uri, { file: (fsPath: string) => ({ fsPath }) });
  Object.assign(vscode.workspace, { fs: { delete: async (uri: { fsPath: string }, o: unknown) => void trashed.push([uri.fsPath, o]) } });
  const h = agentsHandlers({
    cwd: () => places.cwd,
    configDir: () => places.configDir,
    memory: { isOn: () => false, notes: new SharedMemory(undefined) },
    send: async () => {},
    onReply: () => {},
    setupChanged: () => said.push('setup'),
    signedIn: new SignedInAgents({ all: [], check: async () => ({ state: 'missing' }), changed: () => {} }),
    menuIsFolded: () => false,
    foldMenu: () => {},
    changed: (topic) => said.push(topic),
    remember: () => {},
    recall: () => undefined,
    agent: () => 'claude',
    maker: () => ({ ask: 'x', claude: true }),
    workflowByText: undefined as never,
    useAgent: () => {},
    accountChanged: () => {},
    runs: undefined as never,
    inbox: () => undefined,
    remote: () => undefined,
    phone: () => undefined,
    schedules: () => undefined,
    messengers: {} as any,
    askAssistant: async () => ({ text: '', remember: [] }),
    openUrl: async () => {},
    openFolder: () => {},
    chats: { list: () => [], show: () => {} },
  });
  const mine = put('project/.claude/agents/qa.md', agent('qa'));
  await h['agents.delete']({ file: mine });
  assert.deepEqual(trashed.splice(0), [[mine, { recursive: true, useTrash: true }]]);
  await assert.rejects(async () => h['agents.delete']({ file: at('installed/agents/helper.md') }), /read-only/);
  assert.deepEqual(said.splice(0), ['setup', 'agents']);

  // Copies go only if the user wants that, and never one that was changed.
  const twice = put('project/.claude/agents/twice.md', agent('twice'));
  const copies = ['copilot', 'codex', 'antigravity'] as const;
  const row = listCopies(copyPlaces(places), [...copies]);
  void h['copies.make']({ items: (['codex', 'antigravity'] as const).map((to) => ({ ...row.find((r) => r.key === twice)!, to })) });
  const [codex, agy] = [at('project/.codex/agents/twice.toml'), at('project/.agents/agents/twice.md')];
  fs.appendFileSync(agy, 'Mine.\n');
  assert.deepEqual(h['copies.of']({ file: twice }), ['codex']);
  await h['agents.delete']({ file: twice });
  assert.ok(fs.existsSync(codex), 'it stays unless asked');
  await h['agents.delete']({ file: twice, copies: true });
  assert.deepEqual([fs.existsSync(codex), fs.existsSync(agy)], [false, true]);

  const skill = put('project/.claude/skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Tidies\n---\nTidy.\n');
  trashed.splice(0);
  await h['skills.delete']({ file: skill });
  assert.deepEqual(trashed, [[path.dirname(skill), { recursive: true, useTrash: true }]], 'the whole folder');
});

const HOOKS = 'hooks:\n  PreToolUse:\n    - matcher: "Bash"\n      hooks:\n        - type: command\n          command: ./check.sh';

test('other settings, such as hooks, can be added, changed and removed', () => {
  put('project/.claude/agents/a.md', '---\n# mine\nname: a\nmemory: user\ndescription: Does a\n---\nYou.\n');
  const file = at('project/.claude/agents/a.md');
  save(only('a'), { extra: `memory: user\n${HOOKS}` });
  assert.equal(get('project/.claude/agents/a.md'), `---\n# mine\nname: a\nmemory: user\ndescription: Does a\n${HOOKS}\n---\nYou.\n`);
  save(only('a'), { extra: HOOKS.replace('Bash', 'Edit') });
  assert.doesNotMatch(get('project/.claude/agents/a.md'), /memory|Bash/);
  assert.throws(() => save(only('a'), { extra: 'model: opus' }), /model has its own field/);
  assert.ok(file);
});

test('mistakes that Claude Code would ignore silently are reported', () => {
  const wrong: [string, RegExp][] = [
    ['hooks:', /needs an event/],
    ['hooks: yes', /needs an event/],
    ['hooks:\n  PreToolUse:\n    - matcher: Bash\n      command: x', /list called "hooks"/],
    ['hooks:\n  PreToolUse:\n    - hooks:\n        - type: command', /needs a "command"/],
    ['hooks:\n  preToolUse:\n    - hooks: []', /not a hook event/],
    ['mcpServers:\n  - a: [', /mcpServers can't be read/],
    ['memory: user\nmemory: local', /twice/],
    ['just words', /not a setting/],
    ['a: b\n---\nc: d', /only "---"/],
  ];
  for (const [text, message] of wrong) assert.throws(() => readSettings(text), message, text);
  readSettings(`# note\n\ndescription: Loose. Codename: V\n${HOOKS}\nmaxTurns: 3`);
});

test('the list of settings puts in ones that work, and hooks go together', () => {
  let text = '';
  for (const f of AGENT_FIELDS) {
    const next = addField(text, f);
    assert.equal(next.text.slice(next.from, next.to), f.replace ?? f.text.split('\n')[0]);
    text = next.text;
  }
  assert.equal(readSettings(text).filter((e) => e.key === 'hooks').length, 1);
  assert.match(text, /PreToolUse:[\s\S]*PostToolUse:[\s\S]*Stop:/);
  assert.equal(addField(text, AGENT_FIELDS[0]).text, text, 'one that is there is only selected');
});

test('the agent it runs with is kept in its file, and the file in the folder of that agent', () => {
  put('project/.claude/agents/a.md', agent('a', 'model: opus\n'));
  save(only('a'), { by: { agent: 'copilot', model: 'gpt-6-luna', effort: 'high' } }, settings(only('a')));
  assert.equal(get('project/.github/agents/a.agent.md'), agent('a', 'model: gpt-6-luna\nruns-with-effort: high\n'));
  assert.deepEqual([only('a').by, only('a').model, only('a').extra], [{ agent: 'copilot', model: 'gpt-6-luna', effort: 'high' }, '', '']);
  save(only('a'), { by: { agent: 'copilot', model: '', effort: '' } });
  assert.equal(get('project/.github/agents/a.agent.md'), agent('a'));
  save(only('a'), { by: undefined });
  assert.equal(get('project/.agents/agents/a.md'), agent('a'));
  put('project/.claude/agents/b.md', agent('b', 'runs-with: toString\n'));
  assert.equal(only('b').by, undefined);
});

test('the file of a sub-agent is read in any format, without what could run by itself', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const read = (name: string, text: string) => {
    fs.writeFileSync(path.join(dir, name), text);
    return readAgentFile(path.join(dir, name));
  };
  const claude = read(
    'a.md',
    '---\r\nname: qa\r\ndescription: Tests\r\nmodel: haiku\r\nskills: tidy\r\nhooks:\r\n  Stop:\r\n    - x\r\npermissionMode: bypassPermissions\r\nclaude-mcpServers: x\r\nmaxTurns: 5\r\n---\r\nTest it.\r\n',
  );
  assert.deepEqual(claude.dropped, ['hooks', 'permissionMode', 'claude-mcpServers']);
  const { name, model, skills, extra, prompt } = claude.settings;
  assert.deepEqual([name, model, skills, extra, prompt], ['qa', 'haiku', ['tidy'], 'maxTurns: 5', 'Test it.']);
  const copilot = read('dev.agent.md', '---\ndescription: Builds\nmodel: gpt-x\n---\nBuild it.\n').settings;
  assert.deepEqual([copilot.name, copilot.by], ['dev', { agent: 'copilot', model: 'gpt-x', effort: '' }]);
  const codex = read('look.toml', 'name = "look"\ndescription = "Looks"\ndeveloper_instructions = "Only look."\n').settings;
  assert.deepEqual([codex.name, codex.by?.agent, codex.prompt], ['look', 'codex', 'Only look.']);
  // A copy that was made from another one is one of its own here.
  assert.doesNotMatch(JSON.stringify(read('b.md', '---\n# antiphon-copy /x/a.md 0123456789ab\nname: b\ndescription: B\n---\nx\n')), /antiphon-copy/);
  assert.throws(() => read('README.md', '# Hello\n'), /not a sub-agent/);
});
