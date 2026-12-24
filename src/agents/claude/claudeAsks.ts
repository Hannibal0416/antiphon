import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import type { Question } from '../common/asks';

/**
 * What "don't ask again" would allow, in words. Undefined if it shouldn't be
 * offered: there is nothing to save, or it does something we can't explain.
 */
export function describeAlways(updates: PermissionUpdate[] | undefined): string | undefined {
  if (!updates?.length) return undefined;
  const parts: string[] = [];
  for (const u of updates) {
    const where = u.destination === 'session' ? 'for this session' : u.destination === 'userSettings' ? 'in all projects' : 'in this project';
    if (u.type === 'addRules' && u.behavior === 'allow') {
      const rules = u.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : `every ${r.toolName}`));
      parts.push(`allow ${rules.join(', ')} ${where}`);
    } else if (u.type === 'addDirectories') {
      parts.push(`work in ${u.directories.join(', ')} ${where}`);
    } else if (u.type === 'setMode' && u.mode === 'acceptEdits') {
      parts.push(`edit project files without asking ${where}`);
    } else {
      return undefined;
    }
  }
  return parts.join('; ');
}

/** The questions in a call of the AskUserQuestion tool. */
export function parseQuestions(input: Record<string, unknown>): Question[] {
  const list = Array.isArray(input.questions) ? input.questions : [];
  return list.flatMap((q): Question[] => {
    if (typeof q?.question !== 'string') return [];
    const options = (Array.isArray(q.options) ? q.options : []).flatMap((o: Record<string, unknown>) =>
      typeof o?.label === 'string'
        ? [
            {
              label: o.label,
              description: typeof o.description === 'string' ? o.description : '',
              preview: typeof o.preview === 'string' ? o.preview : undefined,
            },
          ]
        : [],
    );
    return [{ question: q.question, header: String(q.header ?? ''), options, multiSelect: q.multiSelect === true }];
  });
}
