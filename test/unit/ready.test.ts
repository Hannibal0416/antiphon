import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ANTIGRAVITY_LEADS } from '@antiphon/core/agents/antigravity/leading';
import { CLAUDE_LEADS } from '@antiphon/shared/agents/claude/leading';
import { CODEX_LEADS } from '@antiphon/core/agents/codex/leading';
import { COPILOT_LEADS } from '@antiphon/core/agents/copilot/leading';
import { listReady as readyAssistants, readReady as readyAssistant } from '@antiphon/core/assistants/ready';
import { AssistantStore } from '@antiphon/core/assistants/store';
import { antigravityReads } from '@antiphon/core/agents/antigravity/files';
import { listSkills } from '@antiphon/core/library/skills';
import { listAgents } from '@antiphon/core/library/store';
import type { PackageView } from '@antiphon/shared/workflows/api';
import { leadBrief } from '@antiphon/shared/workflows/brief';
import { isBlock, nextSteps, stepsIn } from '@antiphon/shared/workflows/flow';
import { importPackage, viewPackage } from '@antiphon/core/workflows/package';
import { listReady, readReady } from '@antiphon/core/workflows/ready';
import { searchReady } from '@antiphon/ui/hub/workflows/readyDialog';
import { openHub } from '../helpers/hub';

/** An empty project of someone who has nothing yet. */
function places(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ready-')));
  const home = process.env.HOME;
  process.env.HOME = path.join(root, 'h');
  t.after(() => {
    process.env.HOME = home;
    fs.rmSync(root, { recursive: true });
  });
  fs.mkdirSync(path.join(root, 'p'));
  return { cwd: path.join(root, 'p'), configDir: path.join(root, 'u') };
}

test('every ready-made workflow brings all it needs, for any agent that leads', (t) => {
  const at = places(t);
  const all = listReady();
  assert.deepEqual(
    all.map((r) => r.id),
    fs
      .readdirSync('ready-made/workflows')
      .filter((n) => !n.startsWith('.'))
      .sort(),
  );
  assert.ok(all.length >= 4);
  for (const { id, description, steps } of all) {
    const p = readReady(id);
    assert.equal(p.workflow.name, id);
    assert.ok(description && steps.every(Boolean), id);
    assert.deepEqual(viewPackage(at, p).needs, [], id);
    const used = new Set(p.workflow.steps.flatMap((s) => s.members.map((m) => m.agent)));
    assert.deepEqual(
      p.agents.map((a) => a.name).filter((n) => !used.has(n)),
      [],
      `${id} brings an agent it doesn't use`,
    );
    // The names of models are Claude's, and the user's own choice should count.
    for (const m of p.workflow.steps.flatMap((s) => s.members)) assert.deepEqual([m.model, m.effort, m.by], ['', '', undefined], id);
    for (const a of p.agents) {
      assert.deepEqual(a.dropped, [], a.name);
      assert.doesNotMatch(a.text, /^(model|effort):/m, a.name);
      assert.ok(antigravityReads(a.text.replace(/^(tools|skills):.*\n/gm, '')), a.name);
    }
    const skills = new Set(p.agents.flatMap((a) => a.skills));
    assert.deepEqual(
      p.skills.map((s) => [s.name, s.dropped]).sort(),
      [...skills].sort().map((s) => [s, []]),
      `${id} brings the skills its agents use, and no others`,
    );
    for (const words of [CLAUDE_LEADS, COPILOT_LEADS, CODEX_LEADS, ANTIGRAVITY_LEADS]) {
      const brief = leadBrief(p.workflow, words);
      for (const title of steps) assert.ok(brief.includes(title), `${id}: ${title}`);
    }
  }
});

const LEADS = [CLAUDE_LEADS, COPILOT_LEADS, CODEX_LEADS, ANTIGRAVITY_LEADS];
/** What the lead is told about the step with this title. */
const told = (brief: string, title: string) => brief.split(/^### /m).find((s) => s.split('\n')[0].endsWith(title))!;

test('spec-driven goes through the groups, and several developers build each at the same time, whoever leads', () => {
  const p = readReady('spec-driven');
  for (const words of LEADS) {
    const brief = leadBrief(p.workflow, words);
    assert.match(told(brief, 'Plan the tasks'), /makes the list `groups`/, words.id);
    const build = told(brief, 'Build');
    assert.match(build, /For each group in groups/, words.id);
    // Right below "Start this agent", or a lead may take it to mean only one.
    assert.match(build, /Start this agent:\n\n- `developer`: One of these for each task of the group, all started together/, words.id);
    assert.match(build, /others are working in the same folder[\s\S]*checks of the whole project once/, words.id);
  }
  const { text } = p.agents.find((a) => a.name === 'developer')!;
  assert.match(text, /run only the tests of your own files/);
});

test('what a review finds after a loop is fixed in a step of its own, only if there is something, and reviewed again', () => {
  for (const [id, loop, item] of [
    ['spec-driven', 'groups', 'group'],
    ['refactor-safely', 'changes', 'change'],
  ]) {
    const { flow, steps } = readReady(id).workflow;
    const [each, until] = flow!.filter(isBlock);
    assert.ok(each.kind === 'each' && until.kind === 'until', id);
    assert.deepEqual([each.list, each.item, steps.find((s) => s.makes)?.title.startsWith('Plan')], [loop, item, true], id);
    // The review comes first, so the last thing that is done is never a fix that nobody looked at, but for the last round.
    const last = until.do.at(-1)!;
    assert.ok(!isBlock(until.do[0]) && isBlock(last) && last.kind === 'if' && !last.else.length, id);
    // Good at once: the fix is left out, and the work can be over.
    const before = stepsIn(until.do).at(-2)!;
    assert.deepEqual([nextSteps(flow!, before).end, nextSteps(flow!, before).steps.includes('fix')], [true, true], id);
    for (const words of LEADS) assert.match(told(leadBrief(readReady(id).workflow, words), 'Fix what was found'), /Only as part of: .*If/, `${id} ${words.id}`);
  }
});

test('ship-feature builds, reviews once and merges one pull request after the other, whoever leads', () => {
  const { workflow } = readReady('ship-feature');
  const { flow, steps } = workflow;
  const [each] = flow!.filter(isBlock);
  assert.ok(each.kind === 'each');
  assert.deepEqual([each.list, steps.find((s) => s.makes === each.list)?.members.map((m) => m.agent)], ['prs', ['spec-writer']]);
  assert.deepEqual(stepsIn(each.do), ['build', 'review', 'fix']);
  // After the fix comes the next pull request or the end, never a second review of this one.
  assert.ok(steps.filter((s) => stepsIn(each.do).includes(s.id)).every((s) => !s.repeat));
  // Good at once: the fix is left out, and the work can be over.
  assert.deepEqual([nextSteps(flow!, 'review').end, nextSteps(flow!, 'review').steps.includes('fix')], [true, true]);
  for (const words of LEADS) {
    const brief = leadBrief(workflow, words);
    assert.match(told(brief, 'Build and open the pull request'), /For each pr in prs/, words.id);
    assert.match(told(brief, 'Review once'), /reviewed only once[^]*merge it now/, words.id);
    assert.match(told(brief, 'Fix what was found, then merge'), /start no second review[^]*merge it/, words.id);
  }
});

test('ship-feature merges only after a yes that is also for merging, and never past a check, whoever leads', () => {
  const { workflow } = readReady('ship-feature');
  assert.match(workflow.description, /Commits, pushes and merges by itself after your yes/, 'said before anybody adds it');
  for (const words of LEADS) {
    const brief = leadBrief(workflow, words);
    const approve = told(brief, 'You approve the spec');
    assert.match(approve, /Say clearly that after a yes, each one is built, reviewed once and merged by itself/, words.id);
    assert.match(approve, /Do not go on without a clear yes/, words.id);
    assert.match(brief, /Until the user has approved the spec[^]*change nothing but the spec/, words.id);
    assert.match(brief, /Wait for the checks[^]*Never use `--admin`, never turn off a check/, words.id);
    // A lead took “decide the rest yourself” for a yes to the spec.
    for (const w of [workflow, readReady('spec-driven').workflow])
      assert.match(told(leadBrief(w, words), 'You approve the spec'), /Always ask, also if the user said to decide things yourself/, words.id);
  }
});

test('an agent or skill that is in several of them is the same everywhere, and comes in only once', (t) => {
  const at = places(t);
  const texts = new Map<string, string>();
  for (const { id } of listReady()) {
    const p = readReady(id);
    for (const a of [...p.agents, ...p.skills]) {
      assert.equal(texts.get(a.name) ?? a.text, a.text, `${a.name} of ${id} differs from the one of another workflow`);
      texts.set(a.name, a.text);
    }
    importPackage(at, p, { name: id, source: 'project' });
  }
  assert.deepEqual([...listAgents(at).map((a) => a.ref), ...listSkills(at).map((s) => s.name)].sort(), [...texts.keys()].sort());
});

test('every ready-made assistant fits any project and agent, and the overview lists them all', (t) => {
  const all = readyAssistants();
  const folders = (kind: string) =>
    fs
      .readdirSync(`ready-made/${kind}`)
      .filter((n) => !n.startsWith('.'))
      .sort();
  assert.deepEqual(
    all.map((a) => a.name),
    folders('assistants'),
  );
  assert.ok(all.length >= 4);
  const store = new AssistantStore(places(t).cwd);
  for (const a of all) {
    assert.ok(a.description && a.instructions, a.name);
    assert.deepEqual([a.agent, a.model, a.memory], ['', '', ''], a.name);
    store.save(undefined, readyAssistant(a.name));
    const { file: _, ...saved } = store.get(a.name);
    assert.deepEqual(saved, a);
  }
  const overview = fs.readFileSync('ready-made/README.md', 'utf8');
  const listed = (kind: string, file: string) => [...overview.matchAll(new RegExp(`\\| \\[([a-z-]+)\\]\\(${kind}/\\1/${file}\\)`, 'g'))].map((m) => m[1]).sort();
  assert.deepEqual([listed('workflows', 'workflow.yml'), listed('assistants', 'assistant.md')], [folders('workflows'), folders('assistants')]);
});

test('only a ready-made one can be asked for', () => {
  for (const id of ['nope', '', '.', '../assistants', '../../docs']) assert.throws(() => readyAssistant(id), /no ready-made assistant/, id);
  for (const id of ['nope', '', '.', '..', '../docs', 'spec-driven/../fix-bug']) assert.throws(() => readReady(id), /no ready-made workflow/, id);
});

test('the page offers them, shows what is in one, and adds it', async (t) => {
  const saved: any[] = [];
  const { workflow, agents, skills } = readReady('fix-bug');
  const fresh = ({ name, description }: { name: string; description: string }) => ({ name, description, dropped: [], as: { project: { name, there: false }, user: { name, there: false } } });
  const view: PackageView = {
    workflow,
    needs: [],
    agents: agents.map(fresh),
    skills: skills.map(fresh),
  };
  const p = await openHub('workflows', {
    'accounts.signedIn': () => [],
    'agents.list': () => ({ agents: [], projectDir: '', userDir: '' }),
    'workflows.list': () => ({ workflows: saved, projectDir: '', userDir: '' }),
    'workflows.teamSettings': () => [],
    'workflows.asking': () => ({ connected: {}, places: {} }),
    'workflows.teamTrack': () => true,
    'runs.list': () => [],
    'workflows.ready': () => listReady(),
    'workflows.readReady': () => view,
    'workflows.import': ({ name, source }) => (saved.push({ ...workflow, name, source, file: `/p/${name}.md`, editedByHand: false }), saved.at(-1)),
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(10);
  // Someone without workflows is asked how to start, and sees one thing at a time.
  const ways = () => p.all('.way strong').map((e) => e.textContent);
  assert.deepEqual(ways(), ['Choose a ready-made one', 'Answer a few questions', 'Describe it in the chat', 'Start with an empty one']);
  p.button('Answer a few questions').click();
  assert.match(p.text('.main'), /What should the team do/);
  p.button('‹ Other ways to start').click();
  assert.equal(ways().length, 4);
  const add = async () => {
    p.$('[data-key="way.ready"]').click();
    p.$('[data-key="ready.fix-bug"]').click();
    await p.settle(10);
  };
  await add();
  assert.match(p.text('.main'), /Add a ready-made workflow.*bug-investigator · new.*Skills.*root-cause · new.*a copy of your own/s);
  assert.doesNotMatch(p.text('.main'), /someone else/);

  // Back in the list, the search is still there. Enter takes the first one.
  const type = (text: string) => p.fill('[data-key="ready.search"]', text);
  const found = () => p.all('.readyRow strong').map((e) => e.textContent);
  const press = (key: string) => p.document.activeElement!.dispatchEvent(new p.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  p.button('Back to the list').click();
  assert.equal(ways().length, 4, 'over the page it was opened from');
  assert.equal(found().length, listReady().length);
  type('nothing like this');
  assert.match(p.text('.readyDialog [role=status]'), /Nothing found/);
  type('bug fi');
  assert.deepEqual(found()[0], 'fix-bug');
  press('ArrowDown');
  assert.equal(p.document.activeElement!.getAttribute('data-key'), 'ready.fix-bug');
  press('ArrowUp');
  press('Enter');
  await p.settle(10);
  assert.equal(p.$('dialog'), null);
  p.button('Back to the list').click();
  assert.equal(p.$('[data-key="ready.search"]').value, 'bug fi');
  press('Enter');
  await p.settle(10);
  p.$('[data-key="import.run"]').click();
  await p.settle(20);
  assert.match(p.text('.main h2'), /\/fix-bug/);

  // A second one gets a name that is free.
  p.$('[data-key="all"]').click();
  p.$('[data-key="way.ready"]').click();
  assert.match(p.text('[data-key="ready.fix-bug"]'), /Added/);
  p.$('[data-key="ready.fix-bug"]').click();
  await p.settle(10);
  assert.equal(p.$('[data-key="import.name"]').value, 'fix-bug-2');
  assert.deepEqual(
    p.calls.filter((c) => /readReady|import/.test(c.name)).map((c) => c.args[0]),
    [{ id: 'fix-bug' }, { id: 'fix-bug' }, { id: 'fix-bug' }, { name: 'fix-bug', source: 'project' }, { id: 'fix-bug' }],
  );
});

test('ready-made workflows are found by any of their words, those with them in the name first', () => {
  const one = (id: string, description: string, ...steps: string[]) => ({ id, description, steps });
  const all = [one('spec-driven', 'Builds a feature', 'Review the code'), one('write-docs', 'Writes a review of the docs'), one('review-change', 'Looks at a change', 'Check')];
  const ids = (text: string) => searchReady(all, text).map((r) => r.id);
  assert.deepEqual(ids('  '), ['spec-driven', 'write-docs', 'review-change']);
  assert.deepEqual(ids('Review'), ['review-change', 'write-docs', 'spec-driven']);
  assert.deepEqual(ids('change review'), ['review-change'], 'in any order');
  assert.deepEqual(ids('review-ch'), ['review-change']);
  assert.deepEqual(ids('bug'), []);
});
