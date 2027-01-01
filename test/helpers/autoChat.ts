import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import type { ListedRun } from '@antiphon/shared/runs/api';
import { AUTO } from '@antiphon/shared/workflows/api';
import { newMember } from '@antiphon/shared/workflows/edit';
import { TEMPLATES } from './templates';
import { startWindow, steps, until } from './window';

// Auto with Orchestrator in a whole window, with a pretend agent.

const template = structuredClone(TEMPLATES.find((x) => x.title === 'Build and review')!.workflow);
/** Of one step. */
export const flow = (name: string) => ({
  ...template,
  name,
  steps: [{ ...template.steps.find((s) => s.kind === 'agents')!, title: 'build', repeat: undefined, members: [newMember('general-purpose')] }],
});
export const agent = (id: string) => ({
  toolCallId: id,
  title: 'Step 1: build',
  kind: 'other',
  status: 'pending',
  rawInput: { description: 'Step 1: build', agent_type: 'general-purpose', prompt: 'Build' },
});
/** What the lead of a job does: it has an agent, and writes a file. */
export const writes = (file: string, text: string, ...more: object[]) =>
  steps(
    { update: { sessionUpdate: 'tool_call', ...agent('a1') } },
    { tool: { toolCallId: 'w1', title: `write ${file}`, kind: 'edit', write: [file, text] }, unasked: true, quiet: true },
    ...more,
    { update: { sessionUpdate: 'tool_call_update', toolCallId: 'a1', status: 'completed', rawOutput: { content: 'Built' } } },
    { say: `Wrote ${file}` },
  );

export async function autoChat(t: TestContext, o: { git?: boolean; settings?: Record<string, unknown> } = {}) {
  const gitIn = (project: string, ...args: string[]) => execFileSync('git', ['-C', project, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
  const prepare = (project: string) => {
    fs.writeFileSync(path.join(project, 'README.md'), '# Shop\n');
    if (o.git !== false) (gitIn(project, 'init', '-q', '-b', 'trunk'), gitIn(project, 'add', '-A'), gitIn(project, 'commit', '-qm', 'x'));
  };
  const w = startWindow(t, { settings: { permissionMode: 'auto', ...o.settings }, prepare });
  const git = (...args: string[]) => gitIn(w.project, ...args);
  const hub = w.hubView();
  await hub.ask('workflows.save', { source: 'project', workflow: flow('build') });
  const read = (file: string) => fs.readFileSync(path.join(w.project, file), 'utf8');
  const page = w.pages[0].look();
  page.say({ type: 'team', file: AUTO });
  const chat = w.window.chats.all[0];
  const infos = () => page.of('info').map((e) => e.text);
  const runs = () => hub.ask('runs.list') as Promise<ListedRun[]>;
  const answer = async (how: 'yes' | 'no') => {
    await until(() => page.of('ask').at(-1)?.ask, 'the question');
    const { ask } = page.of('ask').at(-1)!;
    page.say({ type: 'answerPermission', id: ask!.id, answer: how });
    return ask as { title: string; detail: string };
  };
  return { ...w, git, hub, read, page, chat, c: chat.conversation, infos, runs, answer };
}
