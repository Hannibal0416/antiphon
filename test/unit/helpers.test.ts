import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { AgentInfo } from '@antiphon/shared/library/api';
import { HELPER_MARK, Helpers } from '@antiphon/core/agents/common/helpers';
import type { TaskInfo } from '@antiphon/shared/types';
import type { UsageByModel } from '@antiphon/shared/runs/api';
import { asInFile, cleanWorkflow, emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { leadBrief } from '@antiphon/shared/workflows/brief';
import { StartBlocks, withoutStartBlocks } from '@antiphon/core/agents/common/startBlocks';
import { COPILOT_LEADS } from '@antiphon/core/agents/copilot/leading';
import { CLAUDE_LEADS } from '@antiphon/shared/agents/claude/leading';
import { copilot } from '@antiphon/core/agents/copilot/copilot';
import { othersPrompt } from '@antiphon/core/agents/claude/helperServer';
import { fakeConversation, tick } from '../helpers/conversation';

/** Sessions that do only what the test says. */
function pretend(fail?: string) {
  const sessions: any[] = [];
  const session = (options: any) => {
    const s: any = Object.assign(new EventEmitter(), {
      options,
      sent: [] as string[],
      modes: [] as string[],
      closed: false,
      busy: false,
      start: async () => {
        if (fail) throw new Error(fail);
      },
      set: [] as string[],
      setModel: async (m: string) => {
        if (m === 'gone') throw new Error('Copilot has no model "gone"');
        s.set.push(m);
      },
      setEffort: async (e: string) => {
        if (e === 'max') throw new Error('no');
        s.set.push(e);
      },
      send: (text: string) => s.sent.push(text),
      steer: (text: string, delivered: () => void) => s.steered.push({ text, delivered }),
      steered: [] as any[],
      close: () => (s.closed = true),
      closeAndWait: async () => {},
      interrupt: async () => {},
      setPermissionMode: async (m: string) => s.modes.push(m),
      contextUsage: async () => ({}),
      supportedModels: async () => [],
      supportedCommands: async () => [],
    });
    sessions.push(s);
    return s;
  };
  return { sessions, session };
}

function start(fail?: string) {
  const { sessions, session } = pretend(fail);
  const edited: string[] = [];
  const used: UsageByModel[] = [];
  const asked: string[] = [];
  const roles: Record<string, Partial<AgentInfo>> = {
    reviewer: { prompt: 'Be strict.', tools: ['Read', 'Grep'] },
    dev: { prompt: 'Build it.', tools: ['Read', 'Bash(npm:*)'] },
    tester: { prompt: 'Test it.', by: { agent: 'copilot', model: 'luna', effort: 'low' } },
  };
  const helpers = new Helpers({
    agents: { copilot: { id: 'copilot', name: 'Copilot', session } } as any,
    config: () => ({ model: 'm' }) as any,
    cwd: () => '/p',
    mode: () => 'acceptEdits',
    role: (ref) => roles[ref] as AgentInfo | undefined,
    roles: () => Object.values(roles) as AgentInfo[],
    compactAt: () => undefined,
    askPermission: async (_s, by) => (asked.push(by), { answer: 'yes' }),
    askQuestions: async () => undefined,
    closed: () => {},
    edited: (file) => edited.push(file),
    used: (part) => used.push(part),
    changed: () => {},
  });
  const task = (agent: string, description = 'Step 1: go') => ({ with: 'copilot', agent, description, prompt: 'Look at it.' });
  return { helpers, sessions, edited, used, asked, task };
}

test('a helper gets its role and task, and the lead gets its last message', async () => {
  const { helpers, sessions, edited, asked, task } = start();
  assert.match(await helpers.start(task('reviewer')), /call `wait`/);
  await helpers.start(task('dev', 'Step 1: build'));
  const [a, b] = sessions;
  assert.ok(a.sent[0].startsWith(`${HELPER_MARK} Step 1: go`));
  assert.match(a.sent[0], /Be strict\.[\s\S]*Look at it\./);
  assert.deepEqual([a.options.permissionMode, b.options.permissionMode], ['readOnly', 'acceptEdits'], 'a role that may change nothing stays that way');
  await helpers.setPermissionMode('ask');
  assert.deepEqual([a.modes, b.modes], [[], ['ask']]);
  await a.options.askPermission({}, new AbortController().signal);
  assert.deepEqual(asked, ['Copilot']);

  let reports = '';
  const waiting = helpers.wait().then((r) => (reports = r));
  a.emit('text', 'Let me look.');
  a.emit('tool', { id: '1', name: 'Read', summary: 'a.ts', title: '' });
  a.emit('text', 'All good.');
  a.emit('turnEnd', {});
  b.emit('edited', '/p/x', null);
  b.emit('tasks', [{ id: 't', kind: 'agent', title: 'inner', status: 'running', startedAt: 1, steps: [], toolId: 'x' } satisfies TaskInfo]);
  await tick();
  assert.equal(reports, '', 'it waits for all of them');
  b.emit('turnEnd', { error: 'no more requests' });
  await waiting;
  assert.match(reports, /## Step 1: go\n\nCopilot has reported\.\n\nAll good\.\n\n## Step 1: build\n\nCopilot failed: no more requests\./);
  assert.deepEqual(edited, ['/p/x']);
  assert.deepEqual(
    helpers.tasks.map((t) => [t.id, t.parent, t.status, t.by]),
    [
      ['helper-1', undefined, 'completed', 'Copilot'],
      ['helper-2', undefined, 'failed', 'Copilot'],
      ['helper-2.t', 'helper-2', 'stopped', 'Copilot'],
    ],
  );
  assert.ok(a.closed && b.closed);
  assert.match(await helpers.wait(), /you have all reports/);
  assert.equal(await helpers.leftOver(), undefined);
});

test('what a helper used is passed on at once, and its conversation counts as its tokens', async () => {
  const { helpers, sessions, used, task } = start();
  await helpers.start(task('dev'));
  const part = (input: number) => ({ gemini: { input, output: 1, cacheRead: 0, cacheWrite: 0 } });
  sessions[0].emit('used', part(100), 101);
  sessions[0].emit('used', part(20), 130);
  assert.deepEqual(used, [part(100), part(20)]);
  assert.equal(helpers.tasks[0].tokens, 130);
  helpers.stopAll();
  assert.equal(helpers.tasks[0].tokens, 130, 'also if it was stopped');
});

test('a helper that can not start says why, and stopping ends the wait', async () => {
  const bad = start('Copilot is not signed in');
  await assert.rejects(bad.helpers.start(bad.task('dev')), /Copilot can't be used: Copilot is not signed in/);
  await assert.rejects(bad.helpers.start({ ...bad.task('dev'), with: 'constructor' }), /no agent called/);
  assert.equal(bad.helpers.unread, false);

  const { helpers, sessions, task } = start();
  await helpers.start(task('dev'));
  const left = helpers.leftOver();
  helpers.stopAll();
  assert.equal(await left, undefined);
  assert.equal(sessions[0].closed, true);
  const late = helpers.start(task('dev'));
  helpers.stopAll();
  await assert.rejects(late, /stopped/);
  assert.equal(sessions[1].sent.length, 0);
});

test('in a conversation: the map, the question, and reports the lead did not wait for', async () => {
  const f = fakeConversation();
  const inside = f.conversation as any;
  const claude = pretend();
  const other = pretend();
  inside.session = undefined;
  Object.assign(inside, { agents: { claude: { ...inside.agents.claude, session: claude.session }, copilot: { ...inside.agents.copilot, session: other.session } } });
  inside.helpers.host.agents = inside.agents;
  let map = '';
  f.conversation.on('tasks', (list: TaskInfo[]) => (map = list.map((t) => `${t.title} ${t.by} ${t.status}`).join(', ')));
  await f.conversation.sendText('hi');
  const [lead] = claude.sessions;
  const tools = lead.options.helpers;
  await tools.start({ with: 'copilot', agent: 'general-purpose', description: 'Step 1: go', prompt: 'Do it' });
  const [helper] = other.sessions;
  assert.equal(map, 'Step 1: go Copilot running');
  void helper.options.askPermission({ tool: 'Bash', input: {}, action: 'run a shell command', detail: 'ls' }, new AbortController().signal);
  assert.equal((f.asked() as any).title, 'Copilot wants to run a shell command.');
  lead.emit('turnEnd', {});
  helper.emit('text', 'Found it.');
  helper.emit('turnEnd', {});
  await tick();
  assert.equal(f.asked(), undefined, 'nobody waits for that answer any more');
  assert.equal(lead.sent.at(-1), 'The other agents have reported.');
  f.conversation.useAgent('copilot');
  assert.equal(map, '');
});

test('the lead is told which agents work with Copilot', () => {
  const step = {
    id: 'a',
    kind: 'agents' as const,
    title: 'Check',
    instructions: '',
    members: [{ ...newMember('reviewer', 'Check it'), model: 'gpt-6-luna', effort: 'high' as const, by: 'copilot' as const }],
  };
  const w = cleanWorkflow({ ...emptyWorkflow(), name: 'x', steps: [step] })!;
  assert.deepEqual(w.steps[0].members[0], { agent: 'reviewer', model: 'gpt-6-luna', effort: 'high', by: 'copilot', task: 'Check it' });
  assert.match(leadBrief(w), /mcp__team__start[\s\S]*- `reviewer` \(with: `copilot`, model: `gpt-6-luna`, effort: `high`\): Check it/);
  assert.doesNotMatch(leadBrief(w, copilot.leads), /mcp__/);
  step.members[0].by = 'toString' as never;
  assert.equal('by' in cleanWorkflow({ ...w, steps: [step] })!.steps[0].members[0], false);
});

test('a helper uses the model of its step, or else the one in its file', async () => {
  const { helpers, sessions, task } = start();
  assert.deepEqual(helpers.runsWith('tester'), { agent: 'copilot', model: 'luna', effort: 'low' });
  assert.equal(helpers.runsWith('general-purpose'), undefined);
  await helpers.start(task('dev'));
  await helpers.start(task('tester'));
  await helpers.start({ ...task('tester'), model: 'terra', effort: 'high' });
  assert.deepEqual(
    sessions.map((s) => [s.options.model, ...s.set]),
    [['m'], [undefined, 'luna', 'low'], [undefined, 'terra', 'high']],
  );
  sessions[0].supportedModels = async () => [{ value: 'm', label: 'Model M', description: '', efforts: [] }];
  sessions[0].emit('model', 'm');
  sessions[1].emit('model', 'luna');
  await tick();
  assert.deepEqual(
    helpers.tasks.map((t) => t.model),
    ['Model M', 'luna', undefined],
    'the map can say which one it is',
  );
  assert.match(await helpers.start({ ...task('dev'), effort: 'max' }), /no effort "max", so it uses its default/);
  await assert.rejects(helpers.start({ ...task('dev'), model: 'gone' }), /can't be used: Copilot has no model "gone"/);
  assert.ok(sessions.at(-1).closed);
});

test('what the file of an agent says counts, unless the workflow says otherwise', () => {
  const agents = [{ ref: 'dev' }, { ref: 'tester', hidden: true }, { ref: 'tester', by: { agent: 'copilot', model: 'luna', effort: 'low' } }] as AgentInfo[];
  const real = (change: object) => {
    const { by, model, effort } = asInFile({ ...newMember('tester'), ...change }, agents);
    return [by, model, effort];
  };
  assert.deepEqual(real({}), ['copilot', 'luna', 'low']);
  assert.deepEqual(real({ model: 'opus', effort: 'max' }), [undefined, 'opus', 'max'], 'a Claude model means Claude');
  assert.deepEqual(real({ by: 'copilot', model: 'terra' }), ['copilot', 'terra', 'low']);
  assert.deepEqual(real({ by: 'codex' }), ['codex', '', '']);
  assert.deepEqual(real({ agent: 'dev' }), [undefined, '', '']);
});

const BLOCK =
  '```antiphon-start\n[{"with": "Claude", "agent": "dev", "effort": "huge", "description": "Step 1: go", "prompt": "Use\\n```js\\nx\\n```"}, {"with": "copilot", "agent": "dev", "model": "luna", "description": "Step 1: two", "prompt": "Do"}]\n```';

test('a block that starts agents is taken out of the reply, however it arrives', () => {
  const text = `I hand it out.\n\n${BLOCK}\nMore to come, with \`\`\`js\ncode\n\`\`\` in it.`;
  for (const size of [1, 2, 7, 1000]) {
    const got: any[] = [];
    const blocks = new StartBlocks((t) => got.push(t));
    let shown = '';
    for (let i = 0; i < text.length; i += size) shown += blocks.push(text.slice(i, i + size));
    shown += blocks.end();
    assert.equal(shown, 'I hand it out.\n\nMore to come, with ```js\ncode\n``` in it.', `pieces of ${size}`);
    assert.deepEqual(
      got.map((t) => [t.with, t.model, t.effort, t.prompt]),
      [
        ['claude', undefined, undefined, 'Use\n```js\nx\n```'],
        ['copilot', 'luna', undefined, 'Do'],
      ],
    );
  }
  const got: any[] = [];
  const blocks = new StartBlocks((t) => got.push(t));
  assert.equal(blocks.push('Go.```antiphon-start\n{"with":"codex","agent":"a","description":"d","prompt":"p"}') + blocks.end(), 'Go.', 'one without an end');
  blocks.push('```antiphon-start\n{oops}\n```');
  blocks.push('```antiphon-start\n{"with":"codex"}\n```');
  assert.equal(got[0].with, 'codex');
  assert.match(got[1].message, /valid JSON/);
  assert.match(got[2].message, /agent/);
  assert.equal(blocks.push('a `'), 'a ');
  assert.equal(blocks.end(), '`', 'nothing gets lost');
  assert.equal(withoutStartBlocks(text).includes('antiphon'), false);
  const loose = 'Plan.\n\nantiphon-start\n[{"with":"codex","agent":"a","description":"d","prompt":"[p}"}]\n\\antiphon-start\nNow I wait.';
  for (const size of [1, 3, 500]) {
    let shown = '';
    const n = got.length;
    for (let i = 0; i < loose.length; i += size) shown += blocks.push(loose.slice(i, i + size));
    assert.equal(shown + blocks.end(), 'Plan.\n\nNow I wait.', 'as a small model wrote it');
    assert.equal(got.length, n + 1);
  }
  const entry = '{"with":"codex","agent":"a","description":"d","prompt":"p"}';
  for (const bare of [entry, `[${entry}]`, `\`\`\`json\n[\n ${entry}\n]\n\`\`\``]) {
    for (const size of [1, 4, 500]) {
      const said = `Plan.\n\n${bare}\n\nNow I wait.`;
      const n = got.length;
      let shown = '';
      for (let i = 0; i < said.length; i += size) shown += blocks.push(said.slice(i, i + size));
      assert.equal(shown + blocks.end(), 'Plan.\n\n\nNow I wait.', 'without the name');
      assert.equal(got.length, n + 1);
    }
  }
  for (const text of ['A:\n{"with": 1}\nB', 'A\n```json\n{"with": "x"}\n```\nB', `In a line ${entry} it is text`, 'x\n[1, 2]\n{ a }', '{"with":"codex", ', '```js\nfoo()\n```\n']) {
    const n = got.length;
    let shown = '';
    for (const c of text) shown += blocks.push(c);
    assert.equal(shown + blocks.end(), text);
    assert.equal(got.length, n);
  }
  assert.equal(withoutStartBlocks('The block antiphon-start is `x`.'), 'The block antiphon-start is `x`.', 'only mentioned');
});

test('agents that a lead asks for in its text report with the next message, also if one could not start', async () => {
  const { helpers, sessions, task } = start();
  helpers.startLater(task('dev'));
  helpers.startLater({ ...task('dev', 'Step 1: other'), with: 'nobody' });
  helpers.startLater(new Error('the block could not be read'));
  assert.equal(helpers.unread, true);
  const left = helpers.leftOver();
  await tick();
  sessions[0].emit('text', 'Built.');
  sessions[0].emit('turnEnd', {});
  const all = (await left)!;
  assert.match(all, /Copilot has reported\.\n\nBuilt\.\n\n/);
  assert.match(all, /## Step 1: other\n\nThat did not work: there is no agent called nobody\./);
  assert.match(all, /## Starting an agent\n\nThat did not work: the block/);
  assert.equal(helpers.unread, false);
  assert.equal(await helpers.leftOver(), undefined);

  helpers.startLater(task('dev'));
  helpers.stopAll();
  assert.equal(await helpers.leftOver(), undefined, 'the user stopped it');
  assert.equal(helpers.unread, false);
});

test('an agent of a later step waits for those of earlier ones, whatever the lead writes', async () => {
  const { helpers, sessions, task } = start();
  helpers.startLater(task('dev', 'Step 1: a'));
  helpers.startLater(task('dev', 'Step 1: b'));
  helpers.startLater(task('dev', 'Step 2: check'));
  await tick();
  assert.equal(sessions.length, 2);
  for (const s of [...sessions]) {
    assert.equal(sessions.length, 2);
    s.emit('text', 'Done.');
    s.emit('turnEnd', {});
    await tick();
  }
  assert.match(sessions[2].sent[0], /Step 2: check/);
  helpers.startLater(task('dev', 'Step 3: later'));
  helpers.stopAll();
  await tick();
  assert.equal(sessions.length, 3, 'one that was still waiting does not start after a stop');
});

test('Claude is told about agents that it can not find itself', () => {
  const { helpers } = start();
  const text = othersPrompt([...helpers.others().map((a) => ({ ...a, ref: 'tester', description: 'Tests\nall' }))]);
  assert.match(text, /mcp__team__start[\s\S]*\n- tester \(with: copilot, model: luna, effort: low\): Tests all$/);
  assert.equal(othersPrompt([]), '');
});

test('Copilot leads: the block is not shown, the agent starts, and Copilot gets its report', async () => {
  const f = fakeConversation();
  const inside = f.conversation as any;
  const lead = pretend();
  const other = pretend();
  inside.session = undefined;
  inside.config = { ...inside.config, agent: 'copilot' };
  Object.assign(inside, { agents: { claude: { ...inside.agents.claude, session: other.session }, copilot: { ...copilot, session: lead.session } } });
  inside.helpers.host.agents = inside.agents;
  let shown = '';
  f.conversation.on('assistantText', (t: string) => (shown += t));
  await f.conversation.sendText('hi');
  const [copilotSession] = lead.sessions;
  assert.equal(copilotSession.options.helpers, undefined);
  copilotSession.emit('text', 'Handing out.\n```antiphon-start\n{"with":"claude","agent":"general-purpose","description":"Step 1: go","prompt":"Do it"}\n```', true);
  copilotSession.emit('turnEnd', {});
  await tick();
  assert.equal(shown, 'Handing out.');
  const [helper] = other.sessions;
  assert.match(helper.sent[0], /Do it/);
  assert.equal(helper.options.helper, true);
  copilotSession.sent.length = 0;
  let note = '';
  copilotSession.send = (text: string, context: string) => (copilotSession.sent.push(text), (note = context));
  helper.emit('text', 'Found it.');
  helper.emit('turnEnd', {});
  await tick();
  await tick();
  assert.deepEqual(copilotSession.sent, ['The other agents have reported.']);
  assert.match(note, /Claude has reported\.\n\nFound it\./);
});

test('Copilot chooses a workflow with Auto: the block is not shown, and it gets the instructions', async () => {
  const f = fakeConversation();
  const inside = f.conversation as any;
  const lead = pretend();
  inside.session = undefined;
  inside.config = { ...inside.config, agent: 'copilot' };
  inside.agents = { ...inside.agents, copilot: { ...copilot, session: lead.session } };
  let auto = true;
  f.conversation.team = () => (auto ? { name: 'Auto', auto, brief: 'Choose one' } : undefined);
  f.conversation.findTeam = (name) => (name === 'look' ? { name, brief: 'Brief look', track: { name: '/look', steps: [] } } : undefined);
  let shown = '';
  f.conversation.on('assistantText', (t: string) => (shown += t));
  await f.conversation.sendText('yes');
  const [session] = lead.sessions;
  const sent: string[][] = [];
  session.send = (text: string, context: string) => sent.push([text, context]);
  const choose = async (name: string) => {
    session.emit('text', `Good.\n\`\`\`antiphon-start\n{"workflow":"${name}","request":"Find dogs"}\n\`\`\``, true);
    session.emit('turnEnd', {});
    await tick();
  };
  await choose('look');
  assert.equal(shown, 'Good.');
  assert.equal(sent[0][0], 'Use look.');
  assert.match(sent[0][1], /Brief look\n\nThe request: Find dogs/);
  await choose('nope');
  assert.match(sent[1][1], /no workflow named nope/);
  session.emit('turnEnd', {});
  await tick();
  auto = false;
  await choose('look');
  assert.equal(sent.length, 2, 'once, and only with Auto on');
});

test('each lead is told how to start the others, and what is its own', () => {
  const w = {
    ...emptyWorkflow(),
    name: 'x',
    steps: [
      {
        id: 's1',
        kind: 'agents' as const,
        title: 'Do',
        instructions: '',
        members: [
          { ...newMember('Explore'), by: 'claude' as const, model: 'opus', effort: 'high' as const },
          { ...newMember('dev'), by: 'copilot' as const },
          { ...newMember('dev'), by: 'copilot' as const, model: 'gpt-6-luna' },
          newMember('Explore'),
        ],
      },
    ],
  };
  const forCopilot = leadBrief(w, COPILOT_LEADS);
  const got: any[] = [];
  new StartBlocks((task) => got.push(task)).push(forCopilot);
  assert.deepEqual(
    got.map((t) => [t.with, t.agent, t.model, t.effort, t.description]),
    [
      ['claude', 'Explore', 'opus', 'high', 'Step 1: Explore'],
      ['copilot', 'dev', 'gpt-6-luna', undefined, 'Step 1: dev'],
    ],
    'the block can be used as it is',
  );
  assert.match(forCopilot, /start these 2 agents at the same time, in the same turn:\n\n- `dev`\n- `explore`$/);
  const forClaude = leadBrief(w, CLAUDE_LEADS);
  assert.match(forClaude, /- `Explore` \(model: `opus`, effort: `high`\)\n- `dev` \(with: `copilot`\)/);
  assert.doesNotMatch(forClaude, /antiphon-start/);
  assert.doesNotMatch(leadBrief({ ...w, steps: [{ ...w.steps[0], members: [newMember('dev')] }] }, COPILOT_LEADS), /antiphon-start/);
});

test('the user writes to a helper, and the lead hears about it from us', async () => {
  const { helpers, sessions, task } = start();
  await helpers.start(task('dev'));
  const [s] = sessions;
  const id = helpers.tasks[0].id;
  helpers.tell(id, 'Use tabs');
  assert.match(s.steered[0].text, /The user wrote[\s\S]*Use tabs/);
  assert.equal(helpers.tasks[0].notes![0].state, 'waiting');
  s.emit('text', 'Old report');
  s.steered[0].delivered();
  assert.equal(helpers.tasks[0].notes![0].state, 'delivered');
  s.emit('text', 'New report');
  helpers.tell(id, 'Too late');
  s.emit('turnEnd', {});
  assert.deepEqual(
    helpers.tasks[0].notes!.map((n) => n.state),
    ['delivered', 'missed'],
  );
  const report = await helpers.wait();
  assert.match(report, /the user wrote to it: "Use tabs"\n\nNew report$/);
  assert.doesNotMatch(report, /Old report|Too late/);
  assert.throws(() => helpers.tell(id, 'x'), /already finished/);
});
