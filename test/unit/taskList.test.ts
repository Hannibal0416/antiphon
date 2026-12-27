import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TaskList } from '@antiphon/core/agents/claude/taskList';
import type { TaskInfo } from '@antiphon/shared/types';

function list() {
  let latest: TaskInfo[] = [];
  let reports = 0;
  const tasks = new TaskList((t) => {
    latest = t;
    reports++;
  });
  const system = (subtype: string, task_id: string, rest: object = {}) => tasks.handle({ type: 'system', subtype, task_id, run_id: 'r1', ...rest } as never);
  return {
    tasks,
    reports: () => reports,
    start: (id: string, rest: object = {}) => system('task_started', id, { tool_use_id: `tool-${id}`, description: `Do ${id}`, task_type: 'local_agent', prompt: 'please', ...rest }),
    progress: (id: string, rest: object = {}) => system('task_progress', id, { description: 'Reading a.txt', usage: { total_tokens: 1200, tool_uses: 1, duration_ms: 1 }, ...rest }),
    update: (id: string, patch: object) => system('task_updated', id, { patch }),
    end: (id: string, status = 'completed', rest: object = {}) => system('task_notification', id, { status, summary: 'All good', ...rest }),
    uses: (parent: string | null, id: string, name: string, input: object) =>
      tasks.handle({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } } as never),
    async latest() {
      await new Promise((r) => setTimeout(r, 320));
      return latest;
    },
  };
}

test('follows a subagent from start to report', async () => {
  const l = list();
  l.start('a', { subagent_type: 'Explore' });
  l.progress('a');
  l.uses('tool-a', 't1', 'Read', { file_path: '/x/a.txt' });
  const [running] = await l.latest();
  assert.equal(l.reports(), 1, 'several changes are reported together');
  assert.deepEqual(
    [running.kind, running.title, running.agentType, running.status, running.tokens, running.now, running.prompt],
    ['agent', 'Do a', 'Explore', 'running', 1200, 'Reading a.txt', 'please'],
  );
  assert.deepEqual(running.steps, ['Read /x/a.txt']);
  l.update('a', { status: 'completed' });
  l.end('a', 'completed', { usage: { total_tokens: 3000 } });
  const [done] = await l.latest();
  assert.deepEqual([done.status, done.report, done.tokens, done.now], ['completed', 'All good', 3000, undefined]);
  assert.ok(done.endedAt! >= done.startedAt);
});

test('lists only commands that run in the background', async () => {
  const l = list();
  l.uses(null, 'tool-s', 'Bash', { command: 'npm run watch' });
  l.uses(null, 'tool-w', 'Bash', { command: 'npm test' });
  l.start('s', { task_type: 'local_bash', is_backgrounded: true, prompt: undefined });
  l.start('w', { task_type: 'local_bash', is_backgrounded: false, prompt: undefined });
  l.start('hidden', { ambient: true });
  assert.deepEqual(
    (await l.latest()).map((t) => [t.kind, t.prompt]),
    [['shell', 'npm run watch']],
  );
  l.update('w', { is_backgrounded: true });
  l.end('w', 'stopped');
  const all = await l.latest();
  assert.deepEqual(
    all.map((t) => [t.id, t.status]),
    [
      ['s', 'running'],
      ['w', 'stopped'],
    ],
  );
  assert.equal(all[1].report, undefined);
});

test('knows which subagent started another', async () => {
  const l = list();
  l.start('a');
  l.start('b', { parent_task_id: 'a' });
  assert.deepEqual(
    (await l.latest()).map((t) => t.parent),
    [undefined, 'a'],
  );
});

test('a resumed subagent keeps its past, and late news about the first run is ignored', async () => {
  const l = list();
  l.start('a', { parent_task_id: 'p' });
  l.uses('tool-a', 't1', 'Read', { file_path: 'x' });
  l.end('a');
  l.start('a', { run_id: 'r2', prompt: undefined, tool_use_id: undefined });
  l.end('a'); // of r1
  const [t] = await l.latest();
  assert.deepEqual([t.status, t.parent, t.prompt, t.steps.length], ['running', 'p', 'please', 1]);
});

test('clearing keeps what still runs; when Claude Code exits, everything stops', async () => {
  const l = list();
  l.start('a');
  l.end('a');
  l.start('b');
  l.tasks.cleared();
  assert.deepEqual(
    (await l.latest()).map((t) => t.id),
    ['b'],
  );
  l.tasks.allStopped();
  assert.deepEqual(
    (await l.latest()).map((t) => t.status),
    ['stopped'],
  );
});
