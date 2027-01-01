import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { AgentSettings } from '@antiphon/shared/library/api';
import { chatRequest } from '@antiphon/core/library/chat';
import { copyPlaces, listCopies, madeOf, makeCopies, unmake } from '@antiphon/core/library/copies';
import { howToWrite } from '@antiphon/core/library/homes';
import { listHooks } from '@antiphon/core/library/hooks';
import { Share } from '@antiphon/core/library/share';
import { listAgents, saveAgent } from '@antiphon/core/library/store';
import { importPackage, packWorkflow, readPackage, viewPackage, writePackage } from '@antiphon/core/workflows/package';
import { TEMPLATES } from '../helpers/templates';

const NEW: AgentSettings = {
  name: 'qa',
  description: 'Tests: "all" of it',
  model: '',
  effort: '',
  tools: undefined,
  skills: [],
  color: '',
  extra: '',
  prompt: 'Test C:\\new """now""".\n\nThen report.',
};
const FULL: AgentSettings = {
  ...NEW,
  model: 'opus',
  effort: 'high',
  tools: ['Read', 'Bash(git log:*)', 'mcp__db__query'],
  skills: ['tidy', 'sum'],
  color: 'red',
  extra: 'maxTurns: 3\nhooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: "true"',
};
const MODELS: Record<AgentId, string> = {
  claude: 'haiku',
  copilot: 'gpt-6-luna',
  codex: 'gpt-6',
  antigravity: 'gemini-4-hydrogen',
  grok: 'grok-4.6',
  opencode: 'anthropic/claude-sonnet',
  pi: 'anthropic/claude-sonnet',
};
const PLACE: Record<AgentId, [project: string, personal: string]> = {
  claude: ['p/.claude/agents/qa.md', 'h/.claude/agents/qa.md'],
  copilot: ['p/.github/agents/qa.agent.md', 'h/.copilot/agents/qa.agent.md'],
  codex: ['p/.codex/agents/qa.toml', 'h/.codex/agents/qa.toml'],
  antigravity: ['p/.agents/agents/qa.md', 'h/.gemini/config/agents/qa.md'],
  grok: ['p/.grok/agents/qa.md', 'h/.grok/agents/qa.md'],
  opencode: ['p/.opencode/agents/qa.md', 'h/.config/opencode/agents/qa.md'],
  pi: ['p/.pi/agents/qa.md', 'h/.pi/agent/agents/qa.md'],
};
const IDS = Object.keys(PLACE) as AgentId[];

function setup(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'homes-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (file: string) => path.join(root, file);
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };
  fs.mkdirSync(at('p'));
  const places = {
    cwd: at('p'),
    configDir: at('h/.claude'),
    home: at('h'),
    copilotHome: at('h/.copilot'),
    codexHome: at('h/.codex'),
    grokHome: at('h/.grok'),
    opencodeHome: at('h/.config/opencode'),
    piHome: at('h/.pi/agent'),
  };
  const by = (agent: AgentId, more: Partial<AgentSettings> = {}): AgentSettings => ({ ...NEW, by: { agent, model: MODELS[agent], effort: 'low' }, ...more });
  const files = () =>
    fs
      .readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => !e.isDirectory())
      .map((e) => path.relative(root, path.join(e.parentPath, e.name)))
      .sort();
  return { root, at, put, get: (f: string) => fs.readFileSync(at(f), 'utf8'), places, by, files };
}
/** Without the model for when Claude leads, which has no meaning then. */
const KEPT = { ...FULL, model: '', effort: '' as const };
const settings = (a: AgentSettings): AgentSettings => Object.fromEntries((Object.keys(FULL) as (keyof AgentSettings)[]).concat('by').map((k) => [k, a[k]])) as never;

test('one that runs with an agent is one file, in the folder and format of that agent, and nothing is lost', (t) => {
  const x = setup(t);
  for (const agent of IDS)
    for (const source of ['project', 'user'] as const)
      for (const base of [NEW, FULL]) {
        const wanted = x.by(agent, base);
        const saved = saveAgent(x.places, { source, settings: { ...base, by: wanted.by } });
        const where = PLACE[agent][source === 'project' ? 0 : 1];
        assert.deepEqual(x.files(), [where]);
        assert.deepEqual(settings(saved), settings({ ...base, model: '', effort: '', by: wanted.by }), `${agent} ${source}`);
        assert.deepEqual([saved.source, saved.editable, saved.problem], [source, true, undefined]);
        // Saving again without a change, or with one, keeps everything else.
        const text = x.get(where);
        saveAgent(x.places, { file: saved.file, source, settings: settings(saved) });
        assert.equal(x.get(where), text);
        const changed = saveAgent(x.places, { file: saved.file, source, settings: { ...settings(saved), prompt: 'New.' } });
        assert.deepEqual(settings(changed), { ...settings(saved), prompt: 'New.' });
        fs.rmSync(saved.file);
      }
});

test('each file has only what its agent can read', (t) => {
  const x = setup(t);
  for (const agent of IDS) saveAgent(x.places, { source: 'project', settings: { ...FULL, name: `for-${agent}`, by: x.by(agent).by } });
  const claude = x.get('p/.claude/agents/for-claude.md');
  assert.match(claude, /^runs-with: claude$/m);
  assert.match(claude, /^model: haiku$/m);
  assert.match(claude, /^effort: low$/m);
  const copilot = x.get('p/.github/agents/for-copilot.agent.md');
  assert.match(copilot, /^model: gpt-6-luna$/m);
  assert.match(copilot, /^tools: Read, Bash, db\/query$/m);
  assert.doesNotMatch(copilot, /^(skills|hooks):/m);
  assert.match(copilot, /Use these skills: tidy, sum\.\n$/);
  const antigravity = x.get('p/.agents/agents/for-antigravity.md');
  assert.match(antigravity, /^runs-with-model: gemini-4-hydrogen$/m);
  assert.doesNotMatch(antigravity, /^(model|tools|skills|hooks):/m);
  const codex = x
    .get('p/.codex/agents/for-codex.toml')
    .split('\n')
    .filter((l) => !l.startsWith('#'))
    .join('\n');
  assert.match(codex, /^name = "for-codex"\ndescription = "Tests: \\"all\\" of it"\nmodel = "gpt-6"\nmodel_reasoning_effort = "low"\ndeveloper_instructions = """\nTest C:\\\\new ""\\"now""\\"\./);
  assert.equal(listHooks(x.places).find((g) => g.source === 'inside')?.hooks.length, 1, 'only Claude runs these');

  saveAgent(x.places, { source: 'project', settings: { ...x.by('antigravity', { tools: ['Read', 'Grep'] }), name: 'look' } });
  assert.match(x.get('p/.agents/agents/look.md'), /Only look and report[^\n]*\n$/);
  assert.equal(listAgents(x.places).find((a) => a.name === 'look')!.prompt, NEW.prompt, 'what was added for the agent is not shown as an instruction');
});

test('choosing another agent moves it, takes back copies made here, and replaces no other file', (t) => {
  const x = setup(t);
  let now = saveAgent(x.places, { source: 'project', settings: FULL });
  assert.equal(now.file, x.at('p/.agents/agents/qa.md'));
  for (const agent of [...IDS, ...IDS]) {
    now = saveAgent(x.places, { file: now.file, source: 'project', settings: { ...settings(now), by: x.by(agent).by } });
    assert.deepEqual(x.files(), [PLACE[agent][0]]);
    assert.deepEqual(settings(now), settings({ ...KEPT, by: x.by(agent).by }));
  }
  // Back to whoever leads: from the folder of one agent it goes where all can find it.
  now = saveAgent(x.places, { file: now.file, source: 'project', settings: { ...settings(now), by: x.by('copilot').by } });
  now = saveAgent(x.places, { file: now.file, source: 'project', settings: { ...settings(now), by: undefined } });
  assert.deepEqual(x.files(), ['p/.agents/agents/qa.md']);

  // What the page does: the copy for Codex may be replaced, the one for Copilot goes.
  const places = copyPlaces(x.places);
  const row = listCopies(places, IDS).find((r) => r.name === 'qa')!;
  assert.deepEqual(
    makeCopies(
      places,
      (['claude', 'copilot', 'codex'] as AgentId[]).map((to) => ({ ...row, to })),
    ),
    [],
  );
  const made = madeOf(places, now.file).places;
  const codex = { ...settings(now), by: x.by('codex').by };
  assert.throws(() => saveAgent(x.places, { file: now.file, source: 'project', settings: codex }), /already a file/);
  assert.ok(fs.existsSync(now.file));
  now = saveAgent(
    x.places,
    { file: now.file, source: 'project', settings: codex },
    made.map((m) => m.target),
  );
  made.filter((m) => m.target !== now.file).forEach(unmake);
  assert.deepEqual(x.files(), ['p/.codex/agents/qa.toml']);
});

test('one that was in .claude stays there until another agent is chosen for it', (t) => {
  const x = setup(t);
  x.put('p/.claude/agents/old.md', '---\nname: old\ndescription: d\nruns-with: antigravity\nruns-with-model: gemini-4-hydrogen\nmodel: opus\n---\nx\n');
  const old = listAgents(x.places)[0];
  assert.deepEqual([old.by!.model, old.model], ['gemini-4-hydrogen', 'opus']);
  const saved = saveAgent(x.places, { file: old.file, source: 'project', settings: { ...settings(old), prompt: 'y' } });
  assert.equal(saved.file, old.file);
  const moved = saveAgent(x.places, { file: old.file, source: 'project', settings: { ...settings(saved), by: x.by('codex').by } });
  assert.equal(moved.file, x.at('p/.codex/agents/old.toml'));
  assert.equal(fs.existsSync(old.file), false);
});

test('only the agent it runs with gets it by itself; the others when the user asks', (t) => {
  const x = setup(t);
  const problems: string[] = [];
  const share = new Share({ places: () => x.places, ids: () => IDS, problem: (p) => problems.push(p) });
  for (const agent of IDS) saveAgent(x.places, { source: 'project', settings: { ...FULL, name: `for-${agent}`, by: x.by(agent).by } });
  share.sync();
  assert.deepEqual(
    [x.files(), problems],
    [
      [
        'p/.agents/agents/for-antigravity.md',
        'p/.claude/agents/for-claude.md',
        'p/.codex/agents/for-codex.toml',
        'p/.github/agents/for-copilot.agent.md',
        'p/.grok/agents/for-grok.md',
        'p/.opencode/agents/for-opencode.md',
        'p/.pi/agents/for-pi.md',
      ],
      [],
    ],
  );
  const places = copyPlaces(x.places);
  const rows = listCopies(places, IDS);
  const states = (name: string) => IDS.map((id) => listCopies(places, IDS).find((r) => r.name === name)!.to[id]!.state).join(' ');
  assert.deepEqual(
    IDS.map((id) => states(`for-${id}`)),
    [
      'reads reads missing missing reads missing missing',
      'missing reads missing missing missing missing missing',
      'missing missing reads missing missing missing missing',
      'missing missing missing reads missing missing missing',
      'missing missing missing missing reads missing missing',
      'missing missing missing missing missing reads missing',
      'missing missing missing missing missing missing reads',
    ],
  );
  // Claude can't read the formats of the others, so it gets a copy and not a link.
  assert.deepEqual(
    makeCopies(
      places,
      rows.filter((r) => r.name !== 'for-claude').map((r) => ({ ...r, to: 'claude' as const })),
    ),
    [],
  );
  assert.equal(states('for-codex'), 'copied reads reads missing reads missing missing', 'Copilot and Grok look there too');
  assert.equal(fs.lstatSync(x.at('p/.claude/agents/for-codex.md')).isSymbolicLink(), false);
  assert.match(x.get('p/.claude/agents/for-codex.md'), /^---\n# antiphon-copy agent \w{12}\nname: for-codex\n[\s\S]*^runs-with: codex$/m);
  assert.equal(listAgents(x.places).length, 7, 'a copy is not listed as one of its own');
});

test('files that were written for an agent by hand are listed, and Codex settings we do not know stay', (t) => {
  const x = setup(t);
  x.put('p/.github/agents/plain.agent.md', "---\ndescription: Plans\ntools: ['read', 'edit']\nmodel: gpt-6\n---\nPlan.\n");
  x.put('p/.github/agents/README.md', 'About these.\n');
  x.put('p/.codex/agents/one.toml', "# mine\nname = 'one'\ndescription = \"a \\u00e9 \\\"b\\\"\" # why\nmodel = \"gpt-6\"\n\ndeveloper_instructions = '''\nDo \\n it.\n'''\n");
  x.put('p/.codex/agents/two.toml', 'name = "two"\ndescription = "d"\ndeveloper_instructions = "Do\\nit"\nsandbox_mode = "read-only"\n\n[mcp_servers.db]\nurl = "x"\n');
  x.put('p/.codex/agents/broken.toml', 'name = "bro');
  const all = Object.fromEntries(listAgents(x.places).map((a) => [a.name, a]));
  assert.deepEqual(Object.keys(all).sort(), ['broken', 'one', 'plain', 'two']);
  assert.deepEqual([all.plain.by, all.plain.tools, all.plain.problem], [{ agent: 'copilot', model: 'gpt-6', effort: '' }, ['read', 'edit'], undefined]);
  assert.deepEqual([all.one.description, all.one.prompt, all.one.by!.model, all.one.editable], ['a é "b"', 'Do \\n it.', 'gpt-6', true]);
  assert.deepEqual([all.two.prompt, all.two.editable], ['Do\nit', false]);
  assert.match(all.two.readOnly!, /only Codex knows/);
  assert.equal(all.broken.editable, false);
  assert.throws(() => saveAgent(x.places, { file: all.two.file, source: 'project', settings: settings(all.two) }), /read-only/);
});

test('a file has no leftovers', (t) => {
  const x = setup(t);
  x.put('p/.github/agents/old.agent.md', '---\nname: old\ndescription: d\ntools: Read, Edit\nclaude-model: opus\ncolor: red\nruns-with: copilot\nmodel: gpt-6-luna\nruns-with-effort: low\n---\n\nx\n');
  const [old] = listAgents(x.places);
  assert.equal(old.extra, '');
  saveAgent(x.places, { file: old.file, source: 'project', settings: settings(old), before: settings(old) });
  assert.equal(x.get('p/.github/agents/old.agent.md'), '---\nname: old\ndescription: d\ntools: Read, Edit\ncolor: red\nmodel: gpt-6-luna\nruns-with-effort: low\n---\n\nx\n');
  saveAgent(x.places, { source: 'project', settings: { ...NEW, by: { agent: 'codex', model: '', effort: '' } } });
  assert.match(x.get('p/.codex/agents/qa.toml'), /^name = "qa"\ndescription/);
});

test('a chat is told the folder and the format', (t) => {
  const x = setup(t);
  const note = (agent: AgentId) => chatRequest({ what: 'agent', idea: 'x', source: 'project' }, { dir: '/p/.agents/agents', own: howToWrite(agent, '/home/agents') }).note;
  assert.match(note('codex'), /Codex: one TOML file[\s\S]*Save it as \/home\/agents\/<name>\.toml/);
  assert.doesNotMatch(note('codex'), /one Markdown file/);
  assert.match(note('copilot'), /<name>\.agent\.md/);
  assert.match(note('claude'), /runs-with: claude[\s\S]*one Markdown file/);
  // What it may write then, without anything of ours.
  x.put('p/.agents/agents/made.md', '---\nname: made\ndescription: d\nruns-with: antigravity\n---\nx\n');
  x.put('p/.codex/agents/own.toml', 'name = "own"\ndescription = "d"\ndeveloper_instructions = """\nx\n"""\n');
  assert.deepEqual(
    listAgents(x.places).map((a) => [a.name, a.by!.agent, a.editable]),
    [
      ['made', 'antigravity', true],
      ['own', 'codex', true],
    ],
  );
});

test('a workflow takes them along, and each goes to its own folder again', (t) => {
  const x = setup(t);
  for (const agent of IDS) saveAgent(x.places, { source: 'project', settings: { ...FULL, extra: '', name: `for-${agent}`, by: x.by(agent).by } });
  const workflow = { ...structuredClone(TEMPLATES[1].workflow), name: 'flow' };
  workflow.steps[0].members = IDS.map((id) => ({ agent: `for-${id}`, model: '', effort: '' as const, task: '' }));
  const { files } = packWorkflow(x.places, workflow);
  writePackage(x.at('pack'), files);
  const p = readPackage(x.at('pack'));
  assert.deepEqual(
    viewPackage(x.places, p).agents.map((a) => a.as.project.there),
    IDS.map(() => true),
  );
  const before = IDS.map((id) => settings(listAgents(x.places).find((a) => a.name === `for-${id}`)!));
  fs.rmSync(x.at('p'), { recursive: true });
  fs.mkdirSync(x.at('p'));
  importPackage(x.places, p, { name: 'flow', source: 'project' });
  assert.deepEqual(
    IDS.map((id) => settings(listAgents(x.places).find((a) => a.name === `for-${id}`)!)),
    before,
  );
  assert.ok(fs.existsSync(x.at('p/.codex/agents/for-codex.toml')));
});
