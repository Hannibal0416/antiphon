import { LIMITS, type AutoStart, type ConnectorSettings } from './api';

/** Throws if it can't work. */
export function checkSettings(s: ConnectorSettings): ConnectorSettings {
  const auto = s.auto && { auto: checkAuto(s.auto) };
  const every = Math.max(1, Math.round(s.every) || 5);
  if (s.kind === 'slack') {
    if (!/^[CG][A-Z0-9]{5,}$/.test(s.channel)) throw new Error('choose a channel');
    return { kind: 'slack', channel: s.channel, name: s.name.trim(), word: s.word.trim(), every, ...(s.assistant ? { assistant: String(s.assistant) } : auto) };
  }
  const repo = s.repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '');
  if (s.kind !== 'github' || !/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(repo)) throw new Error('write the repository as owner/name');
  if (!['issues', 'pulls', 'both'].includes(s.what)) throw new Error('choose issues, pull requests or both');
  return { kind: 'github', repo, what: s.what, label: s.label.trim(), every, ...auto };
}

function checkAuto({ workflows, from, limit }: AutoStart): AutoStart {
  if (!Array.isArray(workflows) || !workflows.length) throw new Error('choose the workflows that may start by themselves');
  if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.at(-1)!) throw new Error('choose how many may start in a day');
  // Anything unclear gets the stricter one.
  return { workflows: workflows.map(String), from: from === 'anyone' ? 'anyone' : 'team', limit };
}

/** The same for two connectors that bring in the same. */
export const readsOf = (s: ConnectorSettings): string =>
  JSON.stringify(s.kind === 'slack' ? [s.kind, s.channel, s.word.toLowerCase()] : [s.kind, s.repo.toLowerCase(), s.what, s.label]);
