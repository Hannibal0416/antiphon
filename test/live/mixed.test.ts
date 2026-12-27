import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { listAgents, saveAgent } from '@antiphon/core/library/store';
import { modelsOf } from '@antiphon/core/accounts/models';
import { agents } from '@antiphon/core/agents/index';
import { BOARD_FILE } from '@antiphon/core/board/localBoard';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { AskView } from '@antiphon/shared/agents/common/asks';
import { readConfig } from '@antiphon/core/config';
import { Conversation } from '@antiphon/core/conversation';
import type { TaskInfo } from '@antiphon/shared/types';
import { emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { saveWorkflow } from '@antiphon/core/workflows/store';
import { RunStore } from '@antiphon/core/runs/store';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import { AGENTS, closeAfter, noAccount, project, until } from '../helpers/live';

/** Kept only in the folder of the agent that it runs with. */
function onlyThere(cwd: string, by: AgentId, model: string): void {
  const settings = {
    name: 'checker',
    description: 'Checks pages',
    model: '',
    effort: '' as const,
    by: { agent: by, model, effort: '' as const },
    tools: ['Read', 'Grep'],
    skills: [],
    color: '',
    extra: '',
    prompt: 'Read the page once. End your report with the word PELICAN.',
  };
  const { file } = saveAgent({ cwd, configDir: cwd }, { source: 'project', settings });
  assert.ok(!file.includes('/.claude/'), file);
}

// Those that are installed and signed in, side by side.
for (const { agent: helper, model } of AGENTS.filter((a) => a.agent !== agents.claude))
  test(`Claude leads, and ${helper.name} and Claude work in the same team`, { timeout: 180_000 }, async (t) => {
    const by = helper.id as Exclude<AgentId, 'claude'>;
    const cwd = project(t);
    noAccount(cwd);
    onlyThere(cwd, by, model);
    const places = { cwd, configDir: cwd };
    const { file } = saveWorkflow(places, {
      source: 'project',
      workflow: {
        ...emptyWorkflow(),
        name: 'page',
        description: 'Makes a small web page and checks it',
        steps: [
          {
            id: 'a',
            kind: 'agents',
            title: 'Write',
            instructions: '',
            members: [
              { ...newMember('general-purpose', 'Write one.html in the project folder, with one heading. Do nothing else.'), by, model },
              { ...newMember('general-purpose', 'Write two.html in the project folder with the Write tool, with one heading. Do nothing else.'), model: 'haiku' },
            ],
          },
          { id: 'b', kind: 'agents', title: 'Check', instructions: '', members: [newMember('checker', 'Say whether one.html has a heading.')] },
        ],
      },
    });
    const teams = new TeamChoice({ cwd: () => cwd, configDir: () => cwd, recall: () => file, remember: () => {} });
    const c = new Conversation(cwd, async () => undefined, agents);
    closeAfter(t, async () => {
      await c.detach();
      c.dispose();
    });
    const inside = c as any;
    inside.config.model = 'sonnet';
    inside.config.permissionMode = 'acceptEdits';
    // The cheapest one, whatever the settings say.
    inside.helpers.host.config = () => ({ ...readConfig(by), model });
    c.team = () => teams.current;
    c.role = (ref) => listAgents(places).find((a) => a.ref === ref);
    c.boardFolder = () => cwd;
    const runs = new RunStore(path.join(cwd, 'runs'));
    c.saveRun = (run) => runs.save(run);
    let tasks: TaskInfo[] = [];
    const events: string[] = [];
    c.on('tasks', (list) => (tasks = list));
    c.on('tool', (call) => events.push(call.name));
    c.on('ask', (ask?: AskView) => ask && setTimeout(() => (ask.kind === 'permission' ? c.answerPermission(ask.id, 'yes') : c.answerQuestion(ask.id, ask.options[0].label)), 100));
    const card = () => (fs.existsSync(path.join(cwd, BOARD_FILE)) ? JSON.parse(fs.readFileSync(path.join(cwd, BOARD_FILE), 'utf8')).cards[0] : undefined);
    await c.sendText('Please make the two pages, about cats.');
    await until(() => card()?.work?.state === 'done' && !c.busy, 150_000);

    const [one, two, check] = [`general-purpose ${helper.name}`, 'general-purpose undefined', `checker ${helper.name}`].map((who) => tasks.find((x) => !x.parent && `${x.agentType} ${x.by}` === who)!);
    console.log(
      events.join(' '),
      '\n',
      tasks.map((x) => `${x.id} (in ${x.parent ?? 'lead'}, ${x.agentType}, ${x.startedAt % 1e6} to ${(x.endedAt ?? 0) % 1e6}) ${x.by ?? 'Claude'}: ${x.title}: ${x.report}`).join('\n'),
    );
    assert.ok(one && two && check, events.join(' '));
    assert.ok(check.startedAt >= Math.max(one.endedAt!, two.endedAt!), 'the second step waits for the first');
    assert.match(check.report!, /pelican/i, 'it got the instructions of its role');
    assert.ok(fs.existsSync(path.join(cwd, 'one.html')) && fs.existsSync(path.join(cwd, 'two.html')));
    const files = card()
      .work.files.map((f: { path: string }) => f.path)
      .sort();
    assert.deepEqual(files, ['one.html', 'two.html']);
    assert.deepEqual(
      tasks.filter((x) => x.parent),
      [],
      'a helper does the work itself',
    );
    const [run] = runs.list(cwd, (id) => id === c.run?.id);
    assert.deepEqual([run.state, run.live, run.agents.map((a) => a.by).sort()], ['done', undefined, [helper.name, helper.name, undefined]]);
    assert.ok(run.session && run.agents.every((a) => a.status === 'completed' && a.report));
    // The helpers' conversations are not the user's.
    assert.deepEqual(await helper.saved(readConfig(by)).list(cwd), []);
  });

for (const { agent: helper, model } of AGENTS.filter((a) => a.agent !== agents.claude))
  test(`${helper.name}: its models, and an agent that is set to it in a regular chat`, { timeout: 120_000 }, async (t) => {
    const cwd = project(t);
    noAccount(cwd);
    const models = await modelsOf(helper, readConfig(helper.id as AgentId));
    console.log(models.map((m) => `${m.value || '(default)'} [${m.efforts}]`).join(', '));
    assert.ok(
      models.some((m) => m.value === model),
      'the model of the tests is offered',
    );
    fs.writeFileSync(path.join(cwd, 'page.html'), '<h1>Cats</h1>');
    onlyThere(cwd, helper.id as AgentId, model);
    const c = new Conversation(cwd, async () => undefined, agents);
    closeAfter(t, async () => {
      await c.detach();
      c.dispose();
    });
    const inside = c as any;
    inside.config.model = 'sonnet';
    inside.helpers.host.config = () => ({ ...readConfig(helper.id as AgentId), model });
    c.role = (ref) => listAgents({ cwd, configDir: cwd }).find((a) => a.ref === ref);
    c.roles = () => listAgents({ cwd, configDir: cwd });
    let tasks: TaskInfo[] = [];
    let said = '';
    c.on('tasks', (list) => (tasks = list));
    c.on('assistantText', (text) => (said += text));
    c.on('ask', (ask?: AskView) => ask && setTimeout(() => (ask.kind === 'permission' ? c.answerPermission(ask.id, 'yes') : c.answerQuestion(ask.id, ask.options[0].label)), 100));
    await c.sendText('Have the checker agent check whether page.html has a heading, and tell me the last word of its report.');
    await until(() => /pelican/i.test(said) && !c.busy, 100_000);
    assert.deepEqual(
      tasks.map((x) => [x.agentType, x.by, x.status]),
      [['checker', helper.name, 'completed']],
    );
    assert.equal(tasks[0].model, models.find((m) => m.value === model)!.label);
    const usual = models.find((m) => !m.value)!.resolved;
    console.log('usual:', usual, '| ran with:', tasks[0].model);
    assert.ok(
      models.some((m) => m.value && m.value === usual),
      'the form can name the usual one',
    );
  });
