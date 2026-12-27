import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { summarizeTool } from '@antiphon/core/agents/common/toolText';
import { WorkflowHelper, workflowRequest } from '@antiphon/core/workflows/helper';
import { listWorkflows } from '@antiphon/core/workflows/store';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';

const IDEA = {
  name: 'report',
  description: 'Researches a topic and writes a report',
  steps: [
    {
      title: 'Search',
      agents: [
        { agent: 'Explore', task: 'Find sources' },
        { agent: 'writer', task: 'Outline', model: 'haiku' },
      ],
    },
    { title: 'Your approval', approval: true },
    { title: 'Check', agents: [{ agent: 'general-purpose', task: 'Check facts' }], back_to: 1, max_rounds: 2 },
  ],
};

function start(t: TestContext) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-'));
  process.env.HOME = path.join(cwd, 'home');
  t.after(() => fs.rmSync(cwd, { recursive: true }));
  const places = { cwd, configDir: path.join(cwd, 'config') };
  let chosen: string | undefined;
  let saves = 0;
  const once: unknown[] = [];
  const teams = new TeamChoice({ cwd: () => cwd, configDir: () => places.configDir, recall: () => chosen, remember: (f) => (chosen = f) });
  const helper = new WorkflowHelper({ places: () => places, teams, choose: (f) => teams.choose(f), useOnce: (name, request) => (once.push([name, request]), teams.find(name)!), saved: () => saves++ });
  const agent = () => {
    fs.mkdirSync(path.join(cwd, '.claude/agents'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude/agents/writer.md'), '---\nname: writer\ndescription: Writes reports\n---\nWrite.');
  };
  return { cwd, places, teams, helper, agent, once, saves: () => saves };
}

test('Claude makes a workflow, sees it in the list and switches to it', (t) => {
  const { cwd, places, teams, helper, agent, saves } = start(t);
  assert.match(helper.list(), /None yet[\s\S]*general-purpose[\s\S]*how_to_create/);
  assert.throws(() => helper.save(IDEA), /no agent named writer/);
  assert.equal(saves(), 0);
  agent();
  assert.match(helper.save(IDEA), /Saved as \/report/);
  assert.equal(saves(), 1);
  const [w] = listWorkflows(places.cwd, places.configDir);
  assert.deepEqual([w.source, w.track, w.steps.map((s) => s.kind), w.steps[2].repeat], ['project', true, ['agents', 'approval', 'agents'], { step: 's1', maxRounds: 2 }]);
  assert.throws(() => helper.save(IDEA), /already is a command \/report/, 'never replaces one');
  assert.match(helper.use('/report'), /switched to report[\s\S]*You are the team lead/);
  assert.equal(teams.current?.name, 'report');
  assert.match(helper.list(), /- report \(in use now\): .*Search \(Explore, writer\) → the user approves → Check/);
  helper.use('');
  assert.equal(teams.current, undefined);
  assert.throws(() => helper.use('nope'), /no workflow named nope/);
  assert.ok(helper.howToCreate('agent', false).includes(path.join(cwd, '.agents/agents')));
  assert.ok(helper.howToCreate('hook', true).includes(path.join(places.configDir, 'settings.json')));
  assert.doesNotMatch(helper.howToCreate('skill', false), /pressed a button/);
});

test('with Auto, a workflow is used for one request, and Auto stays on', (t) => {
  const { teams, helper, agent, once } = start(t);
  teams.choose('auto');
  assert.deepEqual([teams.state.active, teams.current], [undefined, undefined], 'not without a workflow');
  agent();
  helper.save(IDEA);
  assert.match(teams.current!.brief, /`report`: Researches a topic and writes a report \(Search → Your approval → Check\)[\s\S]*mcp__workflows__use/);
  assert.match(helper.use('/report', 'Bikes'), /^Lead report for this request[\s\S]*You are the team lead/);
  assert.deepEqual([once, teams.state.active], [[['/report', 'Bikes']], 'auto']);
  assert.equal(helper.use(''), 'Go on without a workflow.');
  assert.equal(teams.state.active, 'auto');
});

test('a mistake in a workflow is explained instead of saved', (t) => {
  const { places, helper } = start(t);
  const steps = [{ title: 'Do', agents: [{ agent: 'general-purpose', task: 'x' }], back_to: 3 }];
  assert.throws(() => helper.save({ ...IDEA, steps }), /goes back to a step/);
  assert.throws(() => helper.save({ ...IDEA, name: 'review', steps: [{ title: 'Do', agents: [{ agent: 'Plan', task: 'x' }] }] }), /command of Claude Code/);
  assert.deepEqual(listWorkflows(places.cwd, places.configDir), []);
});

test('the user sees what would be saved', () => {
  assert.equal(
    summarizeTool('mcp__workflows__save', IDEA),
    '/report: Researches a topic and writes a report\n1. Search (Explore: Find sources; writer: Outline)\n2. Your approval (you approve)\n3. Check (general-purpose: Check facts)',
  );
  assert.match(workflowRequest('', true).note, /mcp__workflows__list[\s\S]*personal/);
});
