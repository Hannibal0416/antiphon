import { setList, setText } from '@antiphon/shared/library/frontmatter';
import { instructions, markdown, onlyThese, ownTools, RUNS_WITH, unused, type CopyFiles } from '../common/files';

const TOOLS: Record<string, string> = { read: 'read', grep: 'grep', glob: 'find', find: 'find', ls: 'ls', edit: 'edit', multiedit: 'edit', write: 'write', bash: 'bash' };

/** Pi has names of its own, and no tools for some of Claude's. One that is limited to those gets what changes nothing. */
function forPi(tools: string[]): string[] {
  const all = tools.flatMap((t) => {
    const name = t.replace(/\(.*$/s, '');
    const [, server, tool] = /^mcp__(.+?)(?:__(.+))?$/.exec(name) ?? [];
    if (server) return [`mcp__${server.replace(/\W/g, '_')}__${tool?.replace(/[^\w*]/g, '_') ?? '*'}`];
    return TOOLS[name.toLowerCase()] ?? [];
  });
  return all.length ? [...new Set(all)] : ['read'];
}

/** Pi has no subagents. This is how its own example of them keeps them, which Antiphon reads too: helpers/pi/extension.mjs. */
export const piFiles: CopyFiles = {
  ending: '.md',
  project: '.pi',
  personal: (p) => p.piHome,
  names: [...unused('model', 'effort', 'skills', 'hooks', 'mcpServers'), [RUNS_WITH.model, 'model'], [RUNS_WITH.effort, 'effort']],
  inWords: ['skills'],
  ...ownTools(forPi),
  copy: (a) => ({
    file: `${a.name}.md`,
    text: markdown(a, instructions(a, piFiles), (f) => {
      if (a.tools) setList(f, 'tools', forPi(a.tools));
      if (a.by?.agent !== 'pi') return;
      if (a.by.model) setText(f, 'model', a.by.model);
      if (a.by.effort) setText(f, 'effort', a.by.effort);
    }),
  }),
  noHooks: 'Pi has no hooks that run a command. What it has for that are extensions, which are programs of their own.',
  howToWrite: `It is a subagent for Pi: one Markdown file. ${onlyThese('optionally tools (separated by commas, from read, grep, find, ls, edit, write, bash; leave it out for all tools); and model, only if the user names one, as provider/model, such as `anthropic/claude-sonnet`')}`,
};
