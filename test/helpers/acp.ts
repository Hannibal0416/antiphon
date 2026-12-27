import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import { AcpSession, type Profile } from '@antiphon/core/agents/acp/acpSession';
import type { PermissionReply, PermissionRequest, SessionOptions } from '@antiphon/core/agents/common/agent';
import { copilotSubagents } from '@antiphon/core/agents/copilot/subagents';
import type { TaskInfo } from '@antiphon/shared/types';

const NOTE = '<voice_conversation>be brief</voice_conversation>';

/** A session with the pretend agent. A message is a list of steps for it to do. */
export async function start(t: TestContext, options: Partial<SessionOptions> = {}, env: Record<string, string> = {}, file = process.execPath, own: Partial<Profile> = {}) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acp-')));
  const modes = { mode: 'agent', allow_all: 'off' };
  const profile: Profile = {
    id: 'copilot',
    name: 'Fake',
    command: { file, args: [path.resolve('test/helpers/fakeAgent.mjs')], env: { ...process.env, ...env } },
    install: 'Install it.',
    signIn: 'Sign in.',
    modes: { ask: modes, acceptEdits: modes, readOnly: modes, plan: { mode: 'plan', allow_all: 'off' }, auto: { mode: 'agent', allow_all: 'auto' } },
    hidden: [],
    instructions: () => NOTE,
    noise: /^Info: cancelled/,
    home: path.join(cwd, 'home'),
    subagents: copilotSubagents,
    copy: async () => 'copy',
    ...own,
  };
  const asked: PermissionRequest[] = [];
  const o = { cwd, asked, answer: 'yes' as PermissionReply['answer'], text: '', spoken: '', modes: [] as string[], edited: [] as unknown[], ends: 0 };
  const session = new AcpSession(
    {
      cwd,
      permissionMode: 'ask',
      askPermission: async (request) => (asked.push(request), { answer: o.answer }),
      askQuestions: async (list) => Object.fromEntries(list.map((q) => [q.question, q.multiSelect ? 'Red, Blue' : (q.options[0]?.label ?? 'my own words')])),
      ...options,
    },
    profile,
  );
  session.on('text', (s, speak) => ((o.text += s), speak && (o.spoken += s)));
  session.on('mode', (m) => o.modes.push(m));
  session.on('edited', (...e) => o.edited.push(e));
  session.on('turnEnd', () => o.ends++);
  t.after(async () => {
    await session.closeAndWait();
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  await session.start();
  const say = (steps: object[] | string) =>
    new Promise<void>((resolve) => {
      o.text = o.spoken = '';
      session.once('turnEnd', () => resolve());
      session.send(typeof steps === 'string' ? steps : JSON.stringify(steps));
    });
  const run = (command: string, ...commands: string[]) => ({ tool: { toolCallId: command, kind: 'execute', title: command, rawInput: { command, commands } } });
  const edit = (file: string, write = 'new\n') => ({
    tool: { toolCallId: file, kind: 'edit', title: 'Edit', locations: [{ path: file }], content: [{ type: 'diff', path: file, oldText: 'old', newText: 'new' }], write: [file, write] },
  });
  return Object.assign(o, { session, say, run, edit });
}

export function watch(a: Awaited<ReturnType<typeof start>>) {
  const seen = { tasks: [] as TaskInfo[], history: [] as TaskInfo[][], tools: [] as string[], results: [] as string[] };
  a.session.on('tasks', (tasks) => (seen.history.push(tasks), (seen.tasks = tasks)));
  a.session.on('tool', (c) => seen.tools.push(c.id));
  a.session.on('toolResult', (r) => seen.results.push(r.id));
  return seen;
}
