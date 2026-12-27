import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { CopyItem } from '@antiphon/shared/library/api';
import { listCommands, saveCommand } from '@antiphon/core/library/commands';
import { copyPlaces, listCopies, makeCopies, removeCopy } from '@antiphon/core/library/copies';
import { newDir, newSources } from '@antiphon/core/library/places';
import { Share } from '@antiphon/core/library/share';
import { listSkills } from '@antiphon/core/library/skills';
import { listAgents, saveAgent } from '@antiphon/core/library/store';
import { listWorkflows, saveWorkflow } from '@antiphon/core/workflows/store';
import { TEMPLATES } from '../helpers/templates';

const NEW = { name: 'qa', description: 'Tests', model: '', effort: '' as const, tools: undefined, skills: [], color: '', extra: '', prompt: 'Test.' };
const COMMAND = { name: 'standup', description: 'Sums up', hint: '', extra: '', prompt: 'Sum up' };

function setup(t: TestContext, ...ids: AgentId[]) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'share-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (file: string) => path.join(root, file);
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };
  fs.mkdirSync(at('p'));
  const before = process.env.COPILOT_HOME;
  process.env.COPILOT_HOME = at('h/.copilot');
  t.after(() => (before === undefined ? delete process.env.COPILOT_HOME : (process.env.COPILOT_HOME = before)));
  const places = { cwd: at('p'), configDir: at('h/.claude'), home: at('h') };
  const problems: string[] = [];
  const start = () => new Share({ places: () => places, ids: () => ids, problem: (p) => problems.push(p) });
  /** Everything there is, with where links lead. */
  const tree = (dir: string): string[] =>
    (fs.existsSync(at(dir)) ? fs.readdirSync(at(dir), { recursive: true, withFileTypes: true }) : [])
      .filter((e) => !e.isDirectory() && fs.realpathSync(e.parentPath) === e.parentPath)
      .map((e) => `${path.relative(at(dir), path.join(e.parentPath, e.name))}${e.isSymbolicLink() ? ` -> ${fs.readlinkSync(path.join(e.parentPath, e.name))}` : ''}`)
      .sort();
  const make = (settings: Partial<typeof NEW> & { model?: string; tools?: string[] } = {}, source: 'project' | 'user' = 'project') => saveAgent(places, { source, settings: { ...NEW, ...settings } });
  return { root, at, put, get: (f: string) => fs.readFileSync(at(f), 'utf8'), places, ids, problems, start, tree, make };
}

test('without Claude, what is new goes to .agents and nothing to .claude', (t) => {
  const x = setup(t, 'copilot');
  const share = x.start();
  x.make();
  saveCommand(x.places, { source: 'project', settings: COMMAND });
  saveWorkflow(x.places, { source: 'project', workflow: { ...TEMPLATES[1].workflow, name: 'flow' } });
  x.put('p/.agents/skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Tidies\n---\nTidy\n');
  assert.equal(share.sync(), true);
  assert.deepEqual(x.tree('p'), [
    '.agents/agents/qa.md',
    '.agents/commands/flow.md',
    '.agents/commands/standup.md',
    '.agents/skills/standup/SKILL.md',
    '.agents/skills/tidy/SKILL.md',
    '.github/agents/qa.agent.md',
  ]);
  assert.equal(share.sync(), false, 'nothing is new any more');
  assert.deepEqual(
    listSkills(x.places).map((s) => s.name),
    ['tidy'],
    'a copy is not listed as one of its own',
  );
  assert.deepEqual(x.problems, []);
});

test('Claude gets links, which work for everyone who has the project, and nothing counts twice', (t) => {
  const x = setup(t, 'claude', 'copilot');
  const share = x.start();
  x.make();
  x.make({ name: 'mine' }, 'user');
  saveCommand(x.places, { source: 'project', settings: { ...COMMAND, name: 'git:tidy' } });
  saveWorkflow(x.places, { source: 'project', workflow: { ...TEMPLATES[1].workflow, name: 'flow' } });
  x.put('p/.agents/skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Tidies\n---\nTidy\n');
  share.sync();
  assert.deepEqual(x.tree('p/.claude'), [
    'agents/qa.md -> ../../.agents/agents/qa.md',
    'commands/flow.md -> ../../.agents/commands/flow.md',
    'commands/git/tidy.md -> ../../../.agents/commands/git/tidy.md',
    'skills/tidy -> ../../.agents/skills/tidy',
  ]);
  assert.deepEqual(x.tree('h/.claude'), [`agents/mine.md -> ${x.at('h/.agents/agents/mine.md')}`]);
  assert.equal(fs.existsSync(x.at('p/.github')), false, "Copilot follows Claude's link");
  assert.deepEqual(x.tree('h/.copilot'), ['agents/mine.agent.md']);
  assert.match(x.get('p/.claude/skills/tidy/SKILL.md'), /Tidies/);
  assert.deepEqual(
    listAgents(x.places).map((a) => [a.file, a.editable, a.problem]),
    [
      [x.at('p/.agents/agents/qa.md'), true, undefined],
      [x.at('h/.agents/agents/mine.md'), true, undefined],
    ],
  );
  assert.deepEqual([listCommands(x.places).length, listWorkflows(x.places.cwd, x.places.configDir, x.places.home).length, listSkills(x.places).length], [1, 1, 1]);
});

test('links and copies follow a change, a new name and a deletion', (t) => {
  const x = setup(t, 'claude', 'antigravity', 'codex');
  const share = x.start();
  const made = x.make({ model: 'opus' });
  saveCommand(x.places, { source: 'project', settings: COMMAND });
  share.sync();
  assert.deepEqual(x.tree('p/.agents'), ['agents/qa.md', 'agents/qa/agent.md', 'commands/standup.md', 'skills/standup/SKILL.md']);
  assert.doesNotMatch(x.get('p/.agents/agents/qa/agent.md'), /model/);
  assert.equal(listAgents(x.places).length, 1);

  const changed = saveAgent(x.places, { file: made.file, source: 'project', settings: { ...made, name: 'tester', prompt: 'Test twice.' } });
  share.sync();
  assert.deepEqual(
    [x.tree('p/.claude/agents'), x.tree('p/.codex'), x.tree('p/.agents/agents')],
    [['tester.md -> ../../.agents/agents/tester.md'], ['agents/tester.toml'], ['tester.md', 'tester/agent.md']],
  );
  assert.match(x.get('p/.codex/agents/tester.toml'), /Test twice/);
  assert.equal(fs.existsSync(x.at('p/.agents/agents/qa')), false);

  // Antigravity can read the original itself now.
  saveAgent(x.places, { file: changed.file, source: 'project', settings: { ...changed, model: '' } });
  share.sync();
  assert.deepEqual(x.tree('p/.agents/agents'), ['tester.md']);

  fs.rmSync(changed.file);
  fs.rmSync(x.at('p/.agents/commands/standup.md'));
  share.sync();
  assert.deepEqual(x.tree('p'), []);
});

test('what is not ours, was changed by hand or was taken away stays like that', async (t) => {
  const x = setup(t, 'claude', 'codex');
  x.put('p/.claude/agents/other.md', '---\nname: other\ndescription: d\n---\nx\n');
  x.put('p/.agents/agents/before.md', '---\nname: before\ndescription: d\n---\nx\n');
  const share = x.start();
  const made = x.make();
  x.put('p/.codex/agents/qa.toml', 'name = "qa"\n');
  x.make({ name: 'hand' });
  share.sync();
  assert.deepEqual(x.tree('p/.claude/agents'), ['hand.md -> ../../.agents/agents/hand.md', 'other.md', 'qa.md -> ../../.agents/agents/qa.md'], 'one that was there before is not shared by itself');
  assert.equal(x.get('p/.codex/agents/qa.toml'), 'name = "qa"\n');

  x.put('p/.codex/agents/hand.toml', x.get('p/.codex/agents/hand.toml') + '# mine\n');
  const item = (to: AgentId): CopyItem => ({ ...listCopies(copyPlaces(x.places), [to]).find((r) => r.name === 'qa')!, to });
  await removeCopy(copyPlaces(x.places), item('claude'), async () => assert.fail('a link needs no Trash'));
  share.sync();
  const again = saveAgent(x.places, { file: made.file, source: 'project', settings: { ...made, prompt: 'New.' } });
  share.sync();
  assert.deepEqual(x.tree('p/.claude/agents'), ['hand.md -> ../../.agents/agents/hand.md', 'other.md'], 'a link the user removed does not come back');
  fs.rmSync(x.at('p/.agents/agents/hand.md'));
  fs.rmSync(again.file);
  share.sync();
  assert.deepEqual([x.tree('p/.claude/agents'), x.tree('p/.codex/agents')], [['other.md'], ['hand.toml', 'qa.toml']]);

  // Half a file for a moment.
  const half = x.make({ name: 'half' });
  share.sync();
  fs.writeFileSync(half.file, '---\nname: half\n---\n');
  share.sync();
  assert.ok(fs.existsSync(x.at('p/.codex/agents/half.toml')));
  fs.rmSync(half.file);
  share.sync();
  assert.equal(fs.existsSync(x.at('p/.codex/agents/half.toml')), false);
});

test('a link never replaces a file, and never leads out of the project', (t) => {
  const x = setup(t, 'claude');
  const places = copyPlaces(x.places);
  x.make();
  x.put('p/.claude/agents/qa.md', 'my notes');
  const row = () => listCopies(places, ['claude']).find((r) => r.name === 'qa')!;
  assert.equal(row().to.claude!.state, 'taken');
  assert.match(makeCopies(places, [{ ...row(), to: 'claude' }])[0], /another one/);
  assert.equal(x.get('p/.claude/agents/qa.md'), 'my notes');
  fs.rmSync(x.at('p/.claude'), { recursive: true });
  fs.mkdirSync(x.at('elsewhere'));
  fs.symlinkSync(x.at('elsewhere'), x.at('p/.claude'));
  assert.match(makeCopies(places, [{ ...row(), to: 'claude' }])[0], /outside/);
  assert.deepEqual(x.tree('elsewhere'), []);
});

test('what Antigravity can not use is said, not copied in vain', (t) => {
  const x = setup(t, 'antigravity');
  const state = (name: string) => listCopies(copyPlaces(x.places), ['antigravity']).find((r) => r.name === name)!.to.antigravity!;
  x.put('p/.agents/agents/lines.md', '---\nname: lines\ndescription: d\ntools:\n  - Read\n---\nx\n');
  x.put('p/.agents/agents/flow.md', '---\nname: flow\ndescription: d\ntools: [Read]\n---\nx\n');
  x.put('p/.agents/agents/text.md', '---\nname: text\ndescription: d\ntools: Read\n---\nx\n');
  x.put('p/.agents/agents/plain.md', '---\nname: plain\ndescription: d\nruns-with: copilot\nmaxTurns: 3\n---\nx\n');
  assert.deepEqual(
    ['lines', 'flow', 'text', 'plain'].map((n) => state(n).state),
    ['no', 'no', 'missing', 'reads'],
  );
  assert.match(state('lines').why!, /one line, separated by commas/);
});

test('a workflow that came with the project can be started with Claude, with its agents', (t) => {
  const x = setup(t, 'claude');
  x.make({ name: 'dev' });
  x.make({ name: 'unused' });
  const { workflow } = structuredClone(TEMPLATES[1]);
  workflow.steps[0].members = [{ agent: 'dev', model: '', effort: '', task: '' }];
  saveWorkflow(x.places, { source: 'project', workflow: { ...workflow, name: 'flow' } });
  const share = x.start();
  assert.equal(share.workflowsForClaude(), true);
  assert.deepEqual(x.tree('p/.claude'), ['agents/dev.md -> ../../.agents/agents/dev.md', 'commands/flow.md -> ../../.agents/commands/flow.md']);
  assert.equal(share.workflowsForClaude(), false);
});

test('folders that are the same one', (t) => {
  const x = setup(t, 'claude');
  fs.mkdirSync(x.at('p/.claude'));
  fs.symlinkSync('.claude', x.at('p/.agents'));
  const share = x.start();
  assert.equal(x.make().file, x.at('p/.claude/agents/qa.md'));
  share.sync();
  assert.deepEqual(x.tree('p/.claude'), ['agents/qa.md']);
  const home = { ...x.places, cwd: x.places.home };
  assert.deepEqual([newSources(home, 'agents'), newSources(x.places, 'agents')], [['user'], ['project', 'user']]);
  assert.equal(newDir(home, 'skills', 'user'), x.at('h/.agents/skills'));
});
