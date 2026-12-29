import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SubagentRules } from '../acp/subagents';

const CHILD = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):/;
const text = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * Antigravity's `invoke_subagent`, as version 1.6.2 reports it. The call returns
 * at once, and the subagent works in the background until the end of the turn.
 * The IDs of its calls begin with its own ID, but only those that need approval
 * are reported, and neither what it writes nor when it is done.
 */
export const antigravitySubagents: SubagentRules = {
  from: (u) => ('toolCallId' in u ? CHILD.exec(u.toolCallId)?.[1] : undefined),
  task({ rawInput }) {
    if (typeof rawInput !== 'object') return undefined;
    const { TypeName, Role, Prompt } = rawInput;
    if (!text(TypeName) || !text(Prompt)) return undefined;
    // The lead of a workflow is told to write "Step 2: name of the agent".
    const role = text(Role).replace(/^step \d+(?:\s*\([^)]*\))?:\s*/i, '');
    return { title: text(Role) || undefined, type: role && role !== Role ? role : text(TypeName), prompt: text(Prompt) };
  },
  relay: {
    steps: ({ title, prompt }) => [
      `Call \`send_message\` for the subagent ${JSON.stringify(title)}, whose task begins with ${JSON.stringify((prompt ?? '').slice(0, 120))}, with the text between the message tags, word for word.`,
    ],
    sent: ({ title }) => (/\bsend_message\b/.test(title ?? '') ? {} : undefined),
  },
  background: () => ({}),
  ended: () => undefined,
  movedOn: ({ rawInput: r }) => typeof r === 'object' && ('questions' in r || 'TypeName' in r),
};

interface Kept {
  conversationId: string;
  subagentDescriptor?: { role?: string };
  spawnStepIndex?: number;
}

/** The session of a subagent, which Antigravity only writes down in its own folder, as of version 1.6.4. Those of one name are in the order in which they were started. */
export function childOf(home: string, sessionId: string, { title, later }: { title: string; later: number }): string | undefined {
  const dir = path.join(home, 'antigravity-cli', 'brain', sessionId, '.system_generated', 'subagents');
  let kept: Kept[];
  try {
    kept = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f): Kept => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  } catch {
    return undefined;
  }
  const same = kept.filter((k) => k.subagentDescriptor?.role === title).sort((a, b) => (a.spawnStepIndex ?? 0) - (b.spawnStepIndex ?? 0));
  const found = same.at(-1 - later);
  // Two of one name that were started in the same step can't be told apart, and the wrong one must not be stopped.
  const alone = same.filter((k) => k.spawnStepIndex === found?.spawnStepIndex).length === 1;
  return found && alone ? found.conversationId : undefined;
}
