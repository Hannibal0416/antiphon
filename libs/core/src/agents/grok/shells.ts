import type { Request } from '../acp/acpSession';
import type { ShellRules } from '../acp/shells';

interface Task {
  task_id: string;
  output?: string;
  exit_code?: number | null;
  signal?: string | null;
  completed?: boolean;
  explicitly_killed?: boolean;
}

/** Grok Build's own requests for commands in the background, as of version 1.0.116. */
export const grokShells = (request: Request, sessionId: string): ShellRules => ({
  moved: ({ rawOutput: r }) => (r?.type === 'BackgroundTaskStarted' ? { id: String(r.task_id) } : undefined),
  background: async ({ callId }) => void (await request('_x.ai/terminal/background', { sessionId, terminalId: callId })),
  stop: async ({ id }) => void (await request('_x.ai/task/kill', { sessionId, taskId: id })),
  async look({ id }) {
    const { result } = await request<{ result?: { tasks?: Task[] } }>('_x.ai/task/list', { sessionId });
    const task = result?.tasks?.find((t) => t.task_id === id);
    if (!task) return undefined;
    const ended = task.explicitly_killed ? 'stopped' : task.exit_code || task.signal ? 'failed' : 'completed';
    return { text: task.output, state: task.completed ? ended : 'running' };
  },
});
