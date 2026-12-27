import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { EarlierTasks, TaskInfo } from '@antiphon/shared/types';
import { fakeConversation } from '../helpers/conversation';

test('the subagents of an agent stay in the map while the user talks to another one', async () => {
  const { conversation: c } = fakeConversation();
  const inside = c as any;
  inside.session = undefined;
  const sessions: any[] = [];
  const session = () => {
    const s = Object.assign(new EventEmitter(), {
      busy: false,
      start: async () => {},
      close() {},
      closeAndWait: async () => {},
      interrupt: async () => {},
      send() {},
      contextUsage: async () => ({}),
      supportedModels: async () => [],
      supportedCommands: async () => [],
    });
    sessions.push(s);
    return s;
  };
  inside.agents = Object.fromEntries(Object.entries(inside.agents).map(([id, a]) => [id, { ...(a as object), session }]));
  let shown = '';
  const word = (list: TaskInfo[]) => list.map((t) => `${t.id} ${t.status}`).join(', ');
  c.on('tasks', (now: TaskInfo[], earlier: EarlierTasks[]) => (shown = [word(now), ...earlier.map((e) => `${e.agent}: ${word(e.tasks)}`)].join(' | ')));
  const task = (id: string, kind: TaskInfo['kind'], status: TaskInfo['status'] = 'running'): TaskInfo => ({ id, kind, status, title: id, startedAt: 1, steps: [] });

  await c.sendText('hi');
  sessions[0].emit('tasks', [task('a', 'agent', 'completed'), task('b', 'agent'), task('s', 'shell')]);
  assert.equal(shown, 'a completed, b running, s running');
  c.useAgent('copilot');
  assert.equal(shown, ' | Claude: a completed, b stopped', 'they ended with its session');
  sessions[0].emit('tasks', [task('late', 'agent')]);
  await c.sendText('hi');
  sessions[0].emit('tasks', [task('late', 'agent')]);
  sessions[1].emit('tasks', [task('c', 'agent', 'completed')]);
  assert.equal(shown, 'c completed | Claude: a completed, b stopped');

  c.useAgent('claude');
  assert.equal(shown, ' | Claude: a completed, b stopped | Copilot: c completed');
  c.newSession();
  assert.equal(shown, ' | Copilot: c completed', 'a new conversation starts with an empty map of its own');
});
