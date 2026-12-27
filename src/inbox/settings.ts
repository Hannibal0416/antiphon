import { isChannel } from '@antiphon/shared/messengers/api';
import { cleanPlace } from '../workflows/askPlaces';
import { LIMITS, messengerOf, type AutoStart, type ConnectorSettings } from '@antiphon/shared/inbox/api';

/** Throws if it can't work. */
export function checkSettings(s: ConnectorSettings): ConnectorSettings {
  const auto = s.auto && { auto: checkAuto(s.auto) };
  const every = Math.max(1, Math.round(s.every) || 5);
  if (s.kind !== 'github') {
    if (!messengerOf(s.kind)) throw new Error('unknown kind of connector');
    if (!isChannel(s.kind, s.channel)) throw new Error('choose a channel');
    if (s.workflow) {
      const place = cleanPlace({ on: s.kind, channel: s.channel, name: s.name, person: String(s.person), personName: String(s.personName) });
      if (!place) throw new Error('choose who you are there: only your messages start work');
      return { kind: s.kind, channel: s.channel, name: s.name.trim(), word: '', every, workflow: String(s.workflow), person: place.person, personName: place.personName };
    }
    const answers = s.assistant && { assistant: String(s.assistant), ...(s.anyone === true && { anyone: true }) };
    return { kind: s.kind, channel: s.channel, name: s.name.trim(), word: s.word.trim(), every, ...(answers || auto) };
  }
  const repo = s.repo
    .trim()
    .replace(/^https:\/\/github\.com\//, '')
    .replace(/(\.git)?\/?$/, '');
  if (!/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(repo)) throw new Error('write the repository as owner/name');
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
export const readsOf = (s: ConnectorSettings): string => JSON.stringify(s.kind === 'github' ? [s.kind, s.repo.toLowerCase(), s.what, s.label] : [s.kind, s.channel, s.word.toLowerCase()]);
