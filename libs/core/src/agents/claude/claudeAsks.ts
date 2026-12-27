import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';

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
