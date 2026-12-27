import * as path from 'node:path';
import { getText, parseFrontmatter, type Frontmatter } from '@antiphon/shared/library/frontmatter';
import { instructions, markdown, onlyThese, RUNS_WITH, unused, type CopyFiles } from '../common/files';

/**
 * It skips a subagent with Claude's settings for these, and ignores others that it doesn't know. With a list
 * of Claude's tools it finds the subagent, but can't start it. Tried with agy in December 2026.
 */
export function antigravityReads(text: string): boolean {
  const f = parseFrontmatter(text);
  const no = (key: string, fine?: string) => f.entries.some((e) => e.key === key) && getText(f, key) !== fine;
  return !no('model', 'inherit') && !no('tools', '[]') && !['skills', 'hooks', 'mcpServers'].some((key) => no(key));
}
/** Written as a YAML list with something in it. */
const listOf = (f: Frontmatter, key: string) => f.entries.some((e) => e.key === key && (/^[\w-]+:\s*\[\s*[^\]\s]/.test(e.lines[0]) || e.lines.slice(1).some((l) => /^\s*-\s/.test(l))));

/** It looks in .agents of a project itself. Its own settings for a model make it skip the file too. */
export const antigravityFiles: CopyFiles = {
  ending: '.md',
  personal: (p) => path.join(p.home, '.gemini', 'config'),
  names: unused('model', 'tools', 'skills', 'hooks', 'mcpServers'),
  inWords: ['skills', 'tools'],
  copy(a, original) {
    if (original !== undefined && listOf(parseFrontmatter(original), 'tools')) throw new Error("it can't start with a list of tools. Write them in one line, separated by commas");
    const text = markdown(a, instructions(a, antigravityFiles));
    // Next to the original, which has settings that it can't read.
    return original === undefined ? { file: `${a.name}.md`, text, rival: `${a.name}/agent.md` } : { file: `${a.name}/agent.md`, text };
  },
  noHooks: "Antigravity's hooks get other input and other tool names, so this command would not work there as it is.",
  howToWrite: `It is a subagent of Antigravity: one Markdown file. ${onlyThese(`the line \`${RUNS_WITH.agent}: antigravity\`; and \`${RUNS_WITH.model}\`, only if the user names one of Antigravity's models. Antigravity skips the file if it has a setting called model, tools, skills or hooks`)} If it should change nothing, say so there.`,
};
