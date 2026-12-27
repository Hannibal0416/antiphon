import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import type { TaskInfo } from '@antiphon/shared/types';
import { liveSession, project, until } from '../helpers/live';
import { saveWorkflow } from '@antiphon/core/workflows/store';
import { TEAM_OFF, TeamChoice, teamNote } from '@antiphon/core/workflows/teamChoice';

const count = (n: number) => `Run exactly this with Bash: for i in $(seq 1 ${n}); do echo "step $i"; sleep 1; done`;

describe('Claude Code', { concurrency: true }, () => {
  test('multiple-choice questions reach the user, and the answer reaches Claude', async (t) => {
    let asked = 0;
    const { seen, say } = await liveSession(t, {
      cwd: project(t),
      askQuestions: async (list) => (asked++, Object.fromEntries(list.map((q) => [q.question, 'Teal, slightly dark']))),
    });
    await say('Use the AskUserQuestion tool once: my favourite colour, 3 options. Then repeat my exact answer.');
    assert.equal(asked, 1);
    assert.match(seen.text, /teal/i);
  });

  test('"don\'t ask again" is remembered', async (t) => {
    const cwd = project(t);
    fs.writeFileSync(path.join(cwd, 'a.txt'), 'hello\n');
    fs.writeFileSync(path.join(cwd, 'b.txt'), 'hey\n');
    const asked: (string | undefined)[] = [];
    const { seen, say } = await liveSession(t, {
      cwd,
      askPermission: async ({ always }) => (asked.push(always), { answer: always ? 'always' : 'yes' }),
    });
    await say(`With the Edit tool, change hello to bye in ${cwd}/a.txt, then in a separate later step change hey to bye in ${cwd}/b.txt.`);
    assert.equal(asked.length, 1);
    assert.ok(seen.modes.includes('acceptEdits'));
    assert.equal(fs.readFileSync(path.join(cwd, 'b.txt'), 'utf8'), 'bye\n');
  });

  test('shows what a command prints while it runs', async (t) => {
    const { seen, say } = await liveSession(t, { cwd: project(t) });
    await say(count(7));
    assert.ok(seen.outputs.length >= 2);
    assert.ok(seen.outputs.every((o) => !o.done));
    assert.match(seen.results[0].text, /step 7/);
  });

  test('a command can move to the background and be stopped', async (t) => {
    const { session, seen, say } = await liveSession(t, { cwd: project(t) });
    session.once('toolOutput', async (o) => {
      await session.runInBackground(o.id);
      setTimeout(() => void session.stopCommand(o.id), 1500);
    });
    await say(`${count(40)}. If it moves to the background, say so and stop.`);
    await until(() => seen.outputs.some((o) => o.done));
    assert.ok(seen.outputs.some((o) => o.background && !o.done));
    assert.equal(seen.outputs.at(-1)?.done, 'stopped');
  });

  test('your changes to an edit are what gets written', async (t) => {
    const cwd = project(t);
    const file = path.join(cwd, 'a.txt');
    fs.writeFileSync(file, 'one\ntwo\n');
    const { seen, say } = await liveSession(t, {
      cwd,
      askPermission: async ({ tool, input }) => ({
        answer: 'yes',
        ...(tool === 'Edit' && { input: { ...input, old_string: 'one\ntwo\n', new_string: 'one\nTWO\n' } }),
      }),
    });
    await say(`Read ${file}, change two to 2 with Edit, then use Write to create ${cwd}/new.txt containing: hi`);
    assert.equal(fs.readFileSync(file, 'utf8'), 'one\nTWO\n');
    assert.deepEqual(
      seen.edited.map((e) => e[1]),
      ['one\ntwo\n', null],
    );
    assert.equal(seen.results.filter((r) => r.diff).length, 2);
  });

  test('subagents and background commands appear in the agent map', async (t) => {
    const cwd = project(t);
    fs.writeFileSync(path.join(cwd, 'a.txt'), 'hello\n');
    const { session, seen, say } = await liveSession(t, { cwd });
    let stopping: Promise<void> | undefined;
    session.on('tasks', (tasks: TaskInfo[]) => {
      const shell = tasks.find((x) => x.kind === 'shell' && x.status === 'running');
      if (shell) stopping ??= session.stopTask(shell.id);
    });
    await say(
      'Use the Agent tool once with run_in_background false, description "Read file": it should Read a.txt and report its first word. ' +
        'Then start this Bash command with run_in_background true: sleep 60. Then say done.',
    );
    await until(() => seen.tasks.some((x) => x.kind === 'shell' && x.status !== 'running'));
    await stopping;
    const agent = seen.tasks.find((x) => x.kind === 'agent');
    assert.deepEqual([agent?.title, agent?.status], ['Read file', 'completed']);
    assert.match(agent!.report!, /hello/i);
    assert.match(agent!.steps.join(), /Read .*a\.txt/);
    assert.ok(agent!.tokens! > 0);
    const shell = seen.tasks.find((x) => x.kind === 'shell');
    assert.deepEqual([shell?.prompt, shell?.status], ['sleep 60', 'stopped']);
  });

  test('files that a subagent makes are reported', async (t) => {
    const cwd = project(t);
    const { seen, say } = await liveSession(t, { cwd, permissionMode: 'acceptEdits' });
    await say(`Use the Agent tool once with subagent_type general-purpose and run_in_background false: it must create ${cwd}/x.txt with the Write tool. Then say done.`);
    assert.deepEqual(seen.edited, [[path.join(cwd, 'x.txt'), null]]);
  });

  test('Claude leads a team, and stops when it is switched off', async (t) => {
    const cwd = project(t);
    const member = (task: string) => ({ agent: 'general-purpose', model: '', effort: '' as const, task });
    const step = (id: string, title: string, members: ReturnType<typeof member>[]) => ({ id, kind: 'agents' as const, title, instructions: '', members });
    const { file } = saveWorkflow(
      { cwd, configDir: cwd },
      {
        source: 'project',
        workflow: {
          name: 'words',
          description: 'Finds words and checks them',
          track: false,
          lead: { agent: '', instructions: 'Tell the agents to answer at once, without using tools.' },
          steps: [step('a', 'Find', [member('Name an animal'), member('Name a fruit')]), step('b', 'Check', [member('Check the spelling')])],
        },
      },
    );
    const choice = new TeamChoice({ cwd: () => cwd, configDir: () => cwd, recall: () => file, remember: () => {} });
    const { session, seen, say } = await liveSession(t, { cwd });
    await say('Find me two words.', teamNote(choice.current!.brief));
    // Agents may work in the background: the turn ends, and goes on when they report.
    const agentTasks = () => seen.tasks.filter((x) => x.kind === 'agent');
    await until(() => agentTasks().length === 3 && agentTasks().every((x) => x.status === 'completed') && !session.busy);
    const agents = agentTasks();
    assert.ok(agents[2].startedAt >= Math.max(agents[0].endedAt!, agents[1].endedAt!), 'the second step waits for the first');
    await say('Find me two more words.', TEAM_OFF);
    assert.equal(agentTasks().length, 3);
  });
});
