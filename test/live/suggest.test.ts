import assert from 'node:assert/strict';
import * as path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import type { AskView } from '@antiphon/shared/agents/common/asks';
import { agents } from '@antiphon/core/agents/index';
import { Conversation } from '@antiphon/core/conversation';
import { emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { WorkflowHelper } from '@antiphon/core/workflows/helper';
import { listWorkflows, saveWorkflow } from '@antiphon/core/workflows/store';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import { closeAfter, noAccount, project, until } from '../helpers/live';

/** A project with one workflow. `pick` chooses the answer to each question. */
function start(t: TestContext, o: { name: string; description: string; task: string; active: boolean | 'auto' }, pick: (ask: Extract<AskView, { kind: 'question' }>) => string) {
  const cwd = project(t);
  noAccount(cwd);
  const places = { cwd, configDir: path.join(cwd, 'config'), home: path.join(cwd, 'home') };
  const { file } = saveWorkflow(places, {
    source: 'project',
    workflow: { ...emptyWorkflow(), name: o.name, description: o.description, steps: [{ id: 'a', kind: 'agents', title: 'Work', instructions: '', members: [newMember('general-purpose', o.task)] }] },
  });
  let chosen: string | undefined = o.active === 'auto' ? 'auto' : o.active ? file : undefined;
  const teams = new TeamChoice({ cwd: () => cwd, configDir: () => places.configDir, home: places.home, recall: () => chosen, remember: (f) => (chosen = f) });
  const permissions: string[] = [];
  const c = new Conversation(cwd, async (message) => (permissions.push(message), /save the workflow/.test(message) ? 'yes' : 'no'), agents);
  closeAfter(t, async () => {
    await c.detach();
    c.dispose();
  });
  (c as any).config.model = 'sonnet';
  c.team = () => teams.current;
  c.findTeam = (name) => teams.find(name);
  c.boardFolder = () => cwd;
  c.workflowTools = new WorkflowHelper({
    places: () => places,
    teams,
    choose: (f) => (teams.choose(f), c.teamSwitched()),
    useOnce: (workflow, request) => c.useOnce({ workflow, request }),
    saved: () => c.setupChanged(),
  });
  const log: string[] = [];
  const seen = { said: '', info: [] as string[], errors: [] as string[] };
  c.on('assistantText', (text: string) => (seen.said += text));
  c.on('info', (text: string) => seen.info.push(text));
  c.on('error', (text: string) => seen.errors.push(text));
  c.on('tool', (call) => log.push(`${call.name} ${call.summary}`));
  c.on('ask', (ask?: AskView) => {
    if (ask?.kind !== 'question') return;
    log.push(`ASK ${ask.question} [${ask.options.map((x) => x.label).join(' | ')}]`);
    setTimeout(() => c.answerQuestion(ask.id, pick(ask)), 100);
  });
  /** Sends a message, and stops Claude once `enough` is true: the rest of the work is not what is tested. */
  const say = async (text: string, enough = () => false) => {
    await c.sendText(text);
    await until(() => !c.busy || enough(), 80_000);
    if (c.busy) await c.interrupt();
  };
  return { c, cwd, places, teams, log, seen, permissions, say };
}

describe('workflows', { concurrency: true }, () => {
  test('a workflow that does not fit: the lead suggests another, and makes it', async (t) => {
    let asked = 0;
    const x = start(t, { name: 'spelling', description: 'Checks the spelling of a text', task: 'Check the spelling', active: true }, (ask) => {
      const wanted = asked++ ? undefined : ask.options.find((o) => /new|create|make/i.test(o.label));
      return (wanted ?? ask.options[0]).label;
    });
    const used = () => x.teams.current?.name !== 'spelling';
    await x.say('Compare the three most popular note-taking apps and make me an HTML report about them. I will want such comparisons every month.', used);
    if (!used()) await x.say('Yes, that is fine, save it like that and use it.', used);
    assert.match(
      x.log.find((l) => !l.startsWith('ToolSearch'))!,
      /mcp__workflows__list/,
      'looks before it starts anything',
    );
    assert.ok(x.log.some((l) => l.startsWith('ASK')));
    assert.equal(listWorkflows(x.cwd, x.places.configDir, x.places.home).length, 2);
    assert.ok(used());
    assert.ok(
      x.permissions.some((p) => /save the workflow/.test(p)),
      'saving asks first',
    );
  });

  test('a regular chat: a workflow that fits is suggested, and used after a yes', async (t) => {
    const x = start(
      t,
      {
        name: 'compare',
        description: 'Compares products, checks every claim, and writes a report',
        task: 'Research the products, check every claim against its source, and write the report',
        active: false,
      },
      (ask) => ask.options[0].label,
    );
    await x.say('Compare the three most popular note-taking apps for me and write a report on them, with every claim checked.', () => !!x.teams.current);
    assert.ok(x.log.some((l) => l.startsWith('mcp__workflows__list')));
    assert.equal(x.teams.current?.name, 'compare');
  });

  test('Auto: a workflow that fits is suggested, used after a yes, and Auto stays on', async (t) => {
    const x = start(
      t,
      {
        name: 'compare',
        description: 'Compares products, checks every claim, and writes a report',
        task: 'Research the products, check every claim against its source, and write the report',
        active: 'auto',
      },
      (ask) => ask.options[0].label,
    );
    // Said once the workflow was really found, unlike the tool call.
    const used = () => x.seen.info.some((l) => /^Auto: .* leads compare for this request/.test(l));
    await x.say('Compare the three most popular note-taking apps for me and write a report on them.', used);
    assert.ok(used(), [...x.log, ...x.seen.info, ...x.seen.errors].join('\n'));
    const at = (start: string) => x.log.findIndex((l) => l.startsWith(start));
    assert.ok(at('ASK') >= 0 && at('ASK') < at('mcp__workflows__use'), 'asks first');
    assert.equal(x.teams.state.active, 'auto');
  });

  test('Auto: a small question suggests nothing', async (t) => {
    const x = start(t, { name: 'compare', description: 'Compares products', task: 'Compare', active: 'auto' }, (ask) => ask.options[0].label);
    await x.say('What is the difference between let and const in JavaScript?');
    assert.deepEqual([x.log, x.seen.errors], [[], []]);
    assert.match(x.seen.said, /const/, 'it did answer');
  });

  test('a small question suggests nothing', async (t) => {
    const x = start(t, { name: 'compare', description: 'Compares products', task: 'Compare', active: false }, (ask) => ask.options[0].label);
    await x.say('What is the difference between let and const in JavaScript?');
    assert.deepEqual([x.log, x.seen.errors], [[], []]);
    assert.match(x.seen.said, /const/, 'it did answer');
  });
});
