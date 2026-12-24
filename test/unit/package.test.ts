import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { listAgents } from '../../src/library/store';
import type { PackageView, Workflow } from '../../src/workflows/api';
import { importPackage, packWorkflow, readPackage, viewPackage, writePackage } from '../../src/workflows/package';
import { listWorkflows, saveWorkflow } from '../../src/workflows/store';
import { openHub } from '../helpers/hub';

const flow: Workflow = {
  name: 'fix-bug', description: 'Fixes: a bug', track: false,
  lead: { agent: '', instructions: 'Be brief.\n\n- yes: "really"\n# no comment' },
  steps: [
    { id: 's1', kind: 'agents', title: 'Fix', instructions: '', members: [{ agent: 'dev', model: 'opus', effort: 'high', task: 'Fix it\nwell' }, { agent: 'Explore', model: 'gpt-6-luna', effort: 'low', by: 'copilot', task: '' }] },
    { id: 's2', kind: 'approval', title: 'Your approval', instructions: 'Good?', members: [], repeat: { step: 's1', maxRounds: 3 } },
    { id: 's3', kind: 'agents', title: 'Review', instructions: 'Look', members: [{ agent: 'tool:qa', model: '', effort: '', task: '' }] },
  ],
};
const DEV = '---\nname: dev\ndescription: Writes code\nskills: tidy\nmcpServers:\n  db:\n    env: SECRET\nmodel: haiku\n---\n\nWrite code.\n';

function setup(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'package-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const add = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const places = (name: string) => {
    fs.mkdirSync(path.join(root, name, 'p'), { recursive: true });
    process.env.HOME = path.join(root, name, 'h');
    return { cwd: path.join(root, name, 'p'), configDir: path.join(root, name, 'u') };
  };
  return { root, add, places, out: path.join(root, 'out/fix-bug') };
}

test('a workflow goes to someone else and works the same there', (t) => {
  const { add, places, out } = setup(t);
  const mine = places('a');
  add('a/u/agents/dev.md', DEV);
  saveWorkflow(mine, { source: 'project', workflow: flow });
  const { files, dropped, needs } = packWorkflow(mine, listWorkflows(mine.cwd, mine.configDir)[0]);
  assert.deepEqual([[...files.keys()], dropped, needs], [['workflow.yml', 'agents/dev.md'], ['mcpServers of dev'], ['tool:qa']]);
  assert.doesNotMatch([...files.values()].join(), /SECRET/);
  assert.match(files.get('workflow.yml')!, /^schema_version: "1\.0"\nworkflow:\n {2}id: fix-bug\n/);
  assert.match(files.get('workflow.yml')!, /type: gate/);
  writePackage(out, files);

  const yours = places('b');
  const p = readPackage(out);
  assert.deepEqual(p.workflow, flow);
  const view = viewPackage(yours, p);
  assert.deepEqual([view.agents[0].as.project, view.needs], [{ name: 'dev', there: false }, ['the agent tool:qa', 'the skill tidy']]);
  const saved = importPackage(yours, p, { name: 'my-fix', source: 'project' });
  assert.deepEqual([saved.name, saved.steps], ['my-fix', flow.steps]);
  assert.deepEqual(listAgents(yours).map((a) => [a.ref, a.source, a.model, a.extra]), [['dev', 'project', 'haiku', '']]);

  // Again: the agent is there already. With one of their own by that name, both stay.
  assert.throws(() => importPackage(yours, p, { name: 'my-fix', source: 'project' }), /already is a command/);
  assert.equal(viewPackage(yours, p).agents[0].as.project.there, true);
  const third = places('c');
  add('c/p/.claude/agents/dev.md', '---\nname: dev\ndescription: Mine\n---\nMine\n');
  const other = importPackage(third, p, { name: 'fix-bug', source: 'project' });
  assert.equal(other.steps[0].members[0].agent, 'dev-2');
  assert.deepEqual(listAgents(third).map((a) => [a.ref, a.description]), [['dev', 'Mine'], ['dev-2', 'Writes code']]);
  assert.deepEqual(viewPackage(third, p).agents[0].as.project, { name: 'dev-2', there: true });
});

test('a folder from anyone can not reach other files, and says what is wrong', (t) => {
  const { root, add, places } = setup(t);
  add('secret.md', DEV);
  const read = (manifest: string, more: Record<string, string> = {}) => () => {
    fs.rmSync(path.join(root, 'x'), { recursive: true, force: true });
    add('x/workflow.yml', manifest);
    for (const [f, text] of Object.entries(more)) add(`x/${f}`, text);
    return readPackage(path.join(root, 'x/workflow.yml'));
  };
  const steps = 'steps:\n  - agents: [dev]\n';
  const head = 'schema_version: "1.0"\nworkflow: { id: a }\n';
  const provides = (name: string, file: string) => `${head}provides:\n  agents:\n    - { name: ${name}, file: ${file} }\n${steps}`;
  assert.equal(read(head + steps)().workflow.steps[0].members[0].agent, 'dev', 'a short form');
  assert.throws(read(provides('dev', '../secret.md')), /not inside/);
  assert.throws(read(provides('../dev', 'dev.md')), /can't be the name/);
  assert.throws(read(provides('dev', 'agents/dev.md')), /is missing/);
  assert.throws(read(provides('qa', 'qa.md'), { 'qa.md': DEV }), /another name/);
  assert.throws(() => {
    read(provides('dev', 'link.md'))();
  }, /missing/);
  fs.symlinkSync(path.join(root, 'secret.md'), path.join(root, 'x/link.md'));
  assert.throws(() => readPackage(path.join(root, 'x')), /link to a place outside/);
  assert.throws(read('workflow: [\n'), /can't be read/);
  assert.throws(read(`${head}steps: []\n`), /at least one agent/);
  assert.throws(read(`schema_version: "2.0"\nworkflow: { id: a }\n${steps}`), /format version 2\.0/);
  assert.throws(read(`${head}steps:\n  - id: a\n    command: speckit.plan\n`), /for spec-kit/);
  add('ext/extension.yml', 'x: 1');
  assert.throws(() => readPackage(path.join(root, 'ext')), /extension for spec-kit/);

  // Nothing stays behind if the workflow can't be saved.
  const p = read(provides('dev', 'dev.md'), { 'dev.md': DEV })();
  const at = places('d');
  assert.throws(() => importPackage(at, p, { name: 'Bad Name', source: 'project' }), /lower case/);
  assert.deepEqual(listAgents(at), []);
});

test('the example in the documentation can be imported', (t) => {
  const { add, root } = setup(t);
  const doc = fs.readFileSync('docs/workflow-format.md', 'utf8');
  const [yml, md] = [/```yaml\n([\s\S]*?)```/.exec(doc)![1], /```markdown\n([\s\S]*?)```/.exec(doc)![1]];
  add('doc/workflow.yml', yml);
  add('doc/agents/bug-fixer.md', md);
  const p = readPackage(path.join(root, 'doc'));
  assert.deepEqual([p.workflow.name, p.workflow.steps.length, p.agents[0].name], ['fix-bug', 4, 'bug-fixer']);
});

test('the page shows what comes in before it is imported', async (t) => {
  const view: PackageView = {
    workflow: flow, needs: ['the agent tool:qa'],
    agents: [{ name: 'dev', description: 'Writes code', dropped: ['hooks'], as: { project: { name: 'dev-2', there: false }, user: { name: 'dev', there: false } } }],
  };
  const p = await openHub('workflows', {
    'accounts.signedIn': () => [],
    'agents.list': () => ({ agents: [], projectDir: '', userDir: '' }), 'workflows.list': () => ({ workflows: saved, projectDir: '', userDir: '' }), 'workflows.teamSettings': () => [], 'workflows.teamTrack': () => true, 'runs.list': () => [],
    'workflows.readPackage': () => view, 'workflows.export': () => true,
    'workflows.import': ({ name, source }) => (saved.push({ ...flow, name, source, file: '/p/x.md', editedByHand: false }), saved[0]),
  });
  const saved: any[] = [];
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(10);
  p.button('Import…').click();
  await p.settle(10);
  assert.match(p.text('.main'), /Fix · dev, Explore \(Copilot · gpt-6-luna\).*comes in as dev-2.*Left out: hooks.*not found here: the agent tool:qa/s);
  p.fill('[data-key="import.source"]', 'user');
  assert.match(p.text('.main'), /dev · new/);
  p.fill('[data-key="import.name"]', 'mine');
  p.$('[data-key="import.run"]').click();
  await p.settle(20);
  assert.deepEqual(p.calls.find((c) => c.name === 'workflows.import')!.args, [{ name: 'mine', source: 'user' }]);
  assert.match(p.text('.main h2'), /\/mine/);
  p.button('Export…').click();
  assert.deepEqual(p.calls.at(-1)!.args, [{ file: '/p/x.md' }]);
});
