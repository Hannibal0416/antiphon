import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';
import * as vscode from 'vscode';
import type { HubContext } from '@antiphon/core/hub/context';
import type { Workflow } from '@antiphon/shared/workflows/api';
import * as edit from '@antiphon/shared/workflows/edit';
import { workflowsHandlers } from '@antiphon/core/workflows/handlers';
import { commandText, leadBrief, listWorkflows, ownWorkflow, saveWorkflow } from '@antiphon/core/workflows/store';
import { readTeam, setTeamValue, teamFile } from '@antiphon/core/workflows/team';
import { firstAnswers, KINDS, suggestName, wizardWorkflow, type KindId } from '@antiphon/shared/workflows/wizard';
import { TEMPLATES } from '../helpers/templates';
import { installPlugin } from '../helpers/plugin';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-test-')));
after(() => fs.rmSync(root, { recursive: true }));
let count = 0;
function places() {
  const dir = path.join(root, String(++count));
  const p = { cwd: path.join(dir, 'project'), configDir: path.join(dir, 'config'), home: path.join(dir, 'home') };
  for (const d of Object.values(p)) fs.mkdirSync(d, { recursive: true });
  process.env.HOME = p.home;
  return p;
}
const template = (title: string) => structuredClone(TEMPLATES.find((t) => t.title === title)!.workflow);
const flow = (change: Partial<Workflow> = {}): Workflow => ({ ...template('Build and review'), ...change });
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test('a workflow comes back from its file as it was', () => {
  const p = places();
  const w = flow({ description: 'Baut "alles": schnell --> 新しい機能 <b>', lead: { agent: 'plug:lead', instructions: "It's\n---\n--> end <!-- antiphon-workflow 0\n{}\n-->\n日本語 🎉" } });
  w.steps[0].instructions = 'Costs $1, uses $ARGUMENTS and !`rm -rf x`\n# Title';
  w.steps[0].members.push({ agent: 'plug:dev', model: 'opus', effort: 'xhigh', task: 'line one\nline two --> "x"' });
  const saved = saveWorkflow(p, { source: 'project', workflow: w });
  assert.equal(saved.file, path.join(p.cwd, '.agents/commands/build-and-review.md'));
  const [read] = listWorkflows(p.cwd, p.configDir);
  assert.deepEqual(edit.cleanWorkflow(read), edit.cleanWorkflow(w));
  assert.equal(read.editedByHand, false);
  assert.equal(read.source, 'project');

  const text = fs.readFileSync(saved.file, 'utf8');
  assert.match(text, /^---\ndescription: .*\nargument-hint: "\[what to work on\]"\n---\n/);
  assert.ok(text.endsWith('\n\n$ARGUMENTS\n'));
  assert.ok(text.includes('Costs \\$1, uses \\$ARGUMENTS and ! `rm'), 'text of the user is not run or replaced');
  assert.deepEqual(fs.readdirSync(path.dirname(saved.file)), ['build-and-review.md'], 'no temporary file is left');
  for (const t of TEMPLATES.slice(1)) assert.deepEqual(edit.findErrors(t.workflow), [], t.title);
});

test('a file that was changed by hand is noticed, other commands are not workflows', () => {
  const p = places();
  const { file } = saveWorkflow(p, { source: 'user', workflow: flow() });
  write(path.join(p.configDir, 'commands/other.md'), '---\ndescription: x\n---\nDo something');
  write(path.join(p.configDir, 'commands/broken.md'), '<!-- antiphon-workflow abc\n{oops\n-->');
  const list = () => listWorkflows(p.cwd, p.configDir);
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace(/\n/g, '\r\n'));
  assert.deepEqual(
    list().map((w) => [w.name, w.editedByHand]),
    [['build-and-review', false]],
    'line ends do not count',
  );
  fs.writeFileSync(file, text.replace('You are the team lead', 'You are the boss'));
  assert.equal(list()[0].editedByHand, true);
  fs.writeFileSync(file, text.replace('"maxRounds": 3', '"maxRounds": 2'));
  assert.equal(list()[0].editedByHand, true);
  saveWorkflow(p, { file, source: 'user', workflow: flow() });
  assert.equal(list()[0].editedByHand, false);
});

test('renaming and moving leave one file, and never replace another command', () => {
  const p = places();
  const first = saveWorkflow(p, { source: 'project', workflow: flow() });
  const other = path.join(p.cwd, '.agents/commands/other.md');
  write(other, 'mine');
  assert.throws(() => saveWorkflow(p, { file: first.file, source: 'project', workflow: flow({ name: 'other' }) }), /already is a command \/other/);
  assert.throws(() => saveWorkflow(p, { source: 'project', workflow: flow() }), /already is a command/);
  assert.throws(() => saveWorkflow(p, { source: 'user', workflow: flow() }), /in this project/);
  write(path.join(p.configDir, 'skills/skilled/SKILL.md'), 'x');
  assert.throws(() => saveWorkflow(p, { source: 'project', workflow: flow({ name: 'skilled' }) }), /already is a skill/);
  assert.equal(fs.readFileSync(other, 'utf8'), 'mine');
  assert.throws(() => saveWorkflow(p, { file: other, source: 'project', workflow: flow({ name: 'x' }) }), /is not a workflow/);

  const moved = saveWorkflow(p, { file: first.file, source: 'user', workflow: flow({ name: 'renamed' }) });
  assert.equal(fs.existsSync(first.file), false);
  assert.deepEqual(
    listWorkflows(p.cwd, p.configDir).map((w) => w.file),
    [moved.file],
  );
});

test('nothing outside the folders for them is written or taken', () => {
  const p = places();
  for (const name of ['../x', 'a/b', '..', 'A', '', 'a--b', 'help']) {
    assert.throws(() => saveWorkflow(p, { source: 'project', workflow: flow({ name }) }), /name/i, name);
  }
  const outside = path.join(p.home, 'outside.md');
  write(outside, commandText(flow()));
  assert.throws(() => ownWorkflow(p, outside), /not in a folder/);
  assert.throws(() => ownWorkflow(p, `${p.cwd}/.claude/commands/../../../home/outside.md`), /not in a folder/);
  assert.throws(() => saveWorkflow(p, { file: outside, source: 'project', workflow: flow() }), /not in a folder/);

  const commands = path.join(p.cwd, '.agents/commands');
  fs.mkdirSync(commands, { recursive: true });
  fs.symlinkSync(outside, path.join(commands, 'linked.md'));
  assert.throws(() => ownWorkflow(p, path.join(commands, 'linked.md')), /link/);
  assert.throws(() => saveWorkflow(p, { source: 'project', workflow: flow({ name: 'linked' }) }), /link/);
  fs.rmSync(commands, { recursive: true });
  fs.symlinkSync(p.home, commands);
  assert.throws(() => saveWorkflow(p, { source: 'project', workflow: flow() }), /link to a place outside/);
  fs.rmSync(commands);
  fs.symlinkSync(path.join(p.home, 'gone'), commands);
  assert.throws(() => saveWorkflow(p, { source: 'project', workflow: flow() }), /link to a place outside/);
  assert.deepEqual(fs.readdirSync(p.home), ['outside.md']);
});

test('the brief names the agents, their settings, approvals and the way back', () => {
  const w = template('Plan, approve, build, test');
  w.lead = { agent: 'plug:boss', instructions: 'Be quick.' };
  w.steps[2].members = [edit.newMember('dev', 'Pages'), { agent: 'plug:api', model: 'opus', effort: 'high', task: '' }];
  const b = leadBrief(w);
  assert.ok(!b.includes('$ARGUMENTS'));
  for (const part of [
    'agent `plug:boss`',
    'folder of the plugin `plug`',
    'Be quick.',
    '### Step 1: Plan',
    'Do not go on without a clear yes.',
    'go back to Step 1: Plan',
    'Start these 2 agents at the same time:\n\n- `dev`: Pages\n- `plug:api` (model: `opus`, effort: `high`)\n',
    'go back to Step 3: Build',
    'at most 3 times',
  ])
    assert.ok(b.includes(part), part);
  assert.match(b, /finish_card/);
  for (const rule of [/every new task to a new agent/, /only that one stops/]) assert.match(b, rule);
  assert.doesNotMatch(b, /end with a short report/);
  assert.match(leadBrief({ ...w, track: false }), /end with a short report/, 'it has no tool for it');
});

test('steps and members can be added, moved and removed', () => {
  const short = (w: Workflow) => w.steps.map((s) => (s.kind === 'approval' ? '?' : s.members.map((m) => m.agent).join('+'))).join(' ');
  let w = edit.addStep(edit.emptyWorkflow(), 0, 'agents', edit.newMember('a'));
  w = edit.addStep(w, 1, 'agents', edit.newMember('b'), edit.newMember('c'));
  w = edit.addStep(w, 1, 'approval');
  assert.equal(short(w), 'a ? b+c');
  assert.equal(new Set(w.steps.map((s) => s.id)).size, 3);
  const [a, q, bc] = w.steps.map((s) => s.id);
  const before = structuredClone(w);

  assert.equal(short(edit.moveStep(w, a, 3)), '? b+c a');
  assert.equal(short(edit.moveStep(w, bc, 0)), 'b+c a ?');
  assert.equal(edit.moveStep(w, q, 1), w);
  assert.equal(edit.moveStep(w, q, 2), w);
  assert.equal(short(edit.moveMember(w, bc, 0, a)), 'a+b ? c');
  assert.equal(edit.moveMember(w, bc, 0, q), w, 'an approval has no agents');
  assert.equal(short(edit.moveMemberToNewStep(w, bc, 1, 0)), 'c a ? b');
  assert.equal(short(edit.removeMember(w, bc, 0)), 'a ? c');
  assert.equal(short(edit.changeMember(w, bc, 1, { agent: 'x' })), 'a ? b+x');
  const back = edit.changeStep(w, bc, { repeat: { step: a, maxRounds: 2 } });
  assert.deepEqual(
    edit.removeStep(back, a).steps.map((s) => s.repeat),
    [undefined, undefined],
  );
  assert.match(edit.findErrors(edit.moveStep(back, bc, 0)).join(), /does not come before/);
  assert.deepEqual(w, before, 'the old one is left as it was');
});

test('says what to fix', () => {
  assert.deepEqual(edit.findErrors(edit.emptyWorkflow()), ['Give the workflow a name.', 'Add a step with at least one agent.']);
  const w = flow({ name: 'Bad Name' });
  w.steps[0].members = [];
  w.steps[1].repeat!.maxRounds = 0;
  w.steps[1].members[0].model = 'gpt';
  const errors = edit.findErrors(w).join('\n');
  for (const e of ['lower case', 'Step 1: Build has no agents', 'must be one of haiku', '1 to 10 rounds']) assert.ok(errors.includes(e), e);
  assert.deepEqual(edit.missingAgents(flow({ lead: { agent: 'gone', instructions: '' } }), ['dev']), ['gone']);
  assert.equal(edit.freeName('a', ['a', 'a-2']), 'a-3');
});

test('the plugin team: narrower files win, and a reset brings the wider value back', () => {
  const p = places();
  write(teamFile(p, 'user'), JSON.stringify({ mine: { keep: 1 }, models: { qa: 'opus', extra: 'x' }, max_parallel: 5 }));
  write(teamFile(p, 'project'), JSON.stringify({ models: { qa: 'fable' } }));
  assert.equal(teamFile(p, 'local'), path.join(p.cwd, '.claude/dev-may-cry/local/openspec-agent-teams.json'));

  let t = setTeamValue(p, 'local', 'models.qa', 'sonnet');
  assert.deepEqual(t.settings['models.qa'], { value: 'sonnet', from: 'local' });
  assert.deepEqual(t.own, ['models.qa']);
  assert.deepEqual(
    readTeam(p, 'user').files,
    (['user', 'project', 'local'] as const).map((scope) => ({ scope, file: teamFile(p, scope) })),
  );
  assert.equal(fs.readFileSync(t.file, 'utf8'), '{\n  "models": {\n    "qa": "sonnet"\n  }\n}\n');
  assert.equal(fs.readFileSync(path.join(path.dirname(t.file), '.gitignore'), 'utf8'), '*\n');
  assert.deepEqual(readTeam(p, 'user').settings['models.qa'], { value: 'opus', from: 'user', overriddenBy: 'local' });
  assert.equal((t.values.models as any).qa, 'sonnet');
  t = setTeamValue(p, 'local', 'models.qa', undefined);
  assert.deepEqual(t.settings['models.qa'], { value: 'fable', from: 'project' });
  assert.deepEqual(t.settings.max_parallel, { value: 5, from: 'user' });
  assert.deepEqual(t.settings.test_first, { value: false, from: 'default' });
  assert.equal(fs.readFileSync(t.file, 'utf8'), '{}\n');

  setTeamValue(p, 'user', 'efforts.qa', 'default');
  assert.deepEqual(JSON.parse(fs.readFileSync(teamFile(p, 'user'), 'utf8')), {
    mine: { keep: 1 },
    models: { qa: 'opus', extra: 'x' },
    max_parallel: 5,
    efforts: { qa: 'default' },
  });
});

test('the plugin team takes only known settings with valid values', () => {
  const p = places();
  const bad: [string, unknown][] = [
    ['nope', 1],
    ['__proto__.x', 1],
    ['models', {}],
    ['models.qa', 'gpt'],
    ['efforts.qa', ''],
    ['max_parallel', 0],
    ['max_parallel', 1.5],
    ['max_parallel', '3'],
    ['test_first', 'yes'],
    ['check_commands', [1]],
    ['auto_lead.autocompact', '5000'],
  ];
  for (const [key, value] of bad) assert.throws(() => setTeamValue(p, 'user', key, value), Error, key);
  assert.equal(fs.existsSync(teamFile(p, 'user')), false);
  setTeamValue(p, 'user', 'auto_lead.autocompact', '200000');
  setTeamValue(p, 'user', 'check_commands', ['npm test']);

  write(teamFile(p, 'project'), '{"sub_agent_context_threshold": 90000}');
  const t = readTeam(p, 'project');
  assert.equal(t.settings['sub_agent_context_threshold'].value, 90000);
  assert.equal(t.settings['sub_agent_context_threshold.haiku'], undefined);
  assert.throws(() => setTeamValue(p, 'project', 'sub_agent_context_threshold.haiku', 90000), /Reset it first/);
  write(teamFile(p, 'project'), 'oops');
  assert.throws(() => setTeamValue(p, 'project', 'max_parallel', 2), /by hand/);
  assert.equal(fs.readFileSync(teamFile(p, 'project'), 'utf8'), 'oops');
  fs.rmSync(path.join(p.cwd, '.claude'), { recursive: true });
  fs.symlinkSync(p.home, path.join(p.cwd, '.claude'));
  assert.throws(() => setTeamValue(p, 'project', 'max_parallel', 2), /outside/);
});

test('the extension side: saving, drafts, the Trash and the plugin team', async () => {
  const p = places();
  const trashed: unknown[] = [];
  Object.assign(vscode.workspace, { fs: { delete: async (uri: { fsPath: string }, o: unknown) => void trashed.push([uri.fsPath, o]) } });
  Object.assign(vscode.Uri, { file: (fsPath: string) => ({ fsPath }) });
  const events: string[] = [];
  const memory = new Map<string, unknown>();
  const ctx = {
    cwd: () => p.cwd,
    configDir: () => p.configDir,
    setupChanged: () => events.push('setup'),
    changed: (topic: string) => events.push(topic),
    remember: (k: string, v: unknown) => memory.set(k, v),
    recall: (k: string) => memory.get(k),
  } as unknown as HubContext;
  const h = workflowsHandlers(ctx, p.home);
  const saved = await h['workflows.save']({ source: 'project', workflow: flow() });
  assert.deepEqual(events.splice(0), ['setup', 'workflows']);
  await h['workflows.keepDrafts']({ drafts: [{ source: 'user', workflow: flow({ name: 'draft' }) }] });
  const list = await h['workflows.list']();
  assert.deepEqual([list.workflows.length, list.drafts?.[0].workflow.name], [1, 'draft']);

  await assert.rejects(async () => h['workflows.delete']({ file: '/etc/hosts' }));
  assert.equal(await h['workflows.delete']({ file: saved.file }), true);
  assert.deepEqual(trashed, [[saved.file, { recursive: true, useTrash: true }]]);
  assert.deepEqual(events, ['setup', 'workflows']);

  const set = { plugin: 'openspec-agent-teams', scope: 'user' as const, key: 'max_parallel', value: 4 };
  assert.deepEqual(await h['workflows.teamSettings']({ scope: 'user' }), []);
  assert.throws(() => h['workflows.setTeamSetting'](set), /not loaded/);
  installPlugin(p.configDir, 'openspec-agent-teams', path.join(p.home, 'plugin'));
  await h['workflows.setTeamSetting'](set);
  assert.equal((await h['workflows.teamSettings']({ scope: 'user' }))[0].settings.max_parallel.value, 4);
});

test('every start of the wizard gives a workflow that can be saved', () => {
  for (const kind of Object.keys(KINDS) as KindId[]) {
    const all = wizardWorkflow({ ...firstAnswers(kind), goal: 'x y' });
    assert.deepEqual(edit.findErrors(all), [], kind);
    // Only the work itself: nothing may go back to a step that is not there.
    const a = firstAnswers(kind);
    for (const s of KINDS[kind].steps) a.on[s.id] = s.on === 'always' || s.id === 'approvePlan';
    const small = wizardWorkflow(a);
    assert.deepEqual(edit.findErrors(small), [], kind);
    assert.deepEqual(
      small.steps.map((s) => [s.id, s.repeat]),
      [
        ['approvePlan', undefined],
        ['work', undefined],
      ],
    );
  }
  assert.equal(suggestName({ goal: '', kind: 'research' }, ['research']), 'research-2');
  assert.equal(suggestName({ goal: '检查链接', kind: 'build' }, []), 'build');
  assert.equal(suggestName({ goal: "Please review my team's pull requests every day", kind: 'other' }, []), 'review-teams-pull');
});
