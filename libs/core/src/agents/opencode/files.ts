import { getText, parseFrontmatter, setText, type Frontmatter } from '@antiphon/shared/library/frontmatter';
import { instructions, markdown, onlyThese, RUNS_WITH, type CopyFiles } from '../common/files';

/** What OpenCode knows, also by its older names. It would send anything else to the model's provider (version 2.7). */
const KNOWN = new Set(
  ['name', 'description', 'mode', 'model', 'system', 'permissions', 'steps', 'hidden', 'color', 'disabled', 'request'].concat([
    'variant',
    'temperature',
    'top_p',
    'prompt',
    'permission',
    'disable',
    'maxSteps',
    'options',
  ]),
);
/** In front of what only Antiphon reads, as comments. */
const OURS = '# antiphon ';
/** Its own `tools`, which is a map and not a list. */
const ITS_TOOLS = 'opencode-tools';
const isMap = (lines: string[]) => /^[\w-]+:\s*\{/.test(lines[0]) || (/^[\w-]+:\s*(?:#.*)?$/.test(lines[0]) && lines.length > 1 && lines.slice(1).every((l) => !/^\s*-\s/.test(l)));
/** Says that a file had no `mode`, so that it can also be talked with. */
const ITS_MODE = 'opencode-mode';
const IS_MODEL = /^[^\s/#]+\/[^\s#]+$/;

type Entry = Frontmatter['entries'][number];
const rekeyed = (e: Entry, key: string): Entry => ({ key, lines: [key + e.lines[0].slice(e.key!.length), ...e.lines.slice(1)] });

/** With a setting of ours that it doesn't have, or has in another form, it skips the file, or passes it on. */
function writing(f: Frontmatter): void {
  const [model, effort] = [getText(f, RUNS_WITH.model), getText(f, RUNS_WITH.effort)];
  const anyMode = f.entries.some((e) => e.key === ITS_MODE);
  const isItsModel = !!model && IS_MODEL.test(model);
  /** An empty line ends a setting here, but not for OpenCode, so what follows belongs to one that it doesn't get. */
  let isHidden = false;
  f.entries = f.entries.flatMap((e): Entry[] => {
    if (!e.key) return isHidden ? [{ lines: e.lines.map((l) => OURS + l) }] : [e];
    isHidden = false;
    if (e.key === ITS_MODE) return [];
    if (e.key === ITS_TOOLS) return [rekeyed(e, 'tools')];
    if (isItsModel && e.key === RUNS_WITH.model) return [{ key: 'model', lines: [`model: ${model}${effort ? `#${effort}` : ''}`] }];
    if (isItsModel && e.key === RUNS_WITH.effort) return [];
    const isIts = e.key === 'color' ? /^#[0-9a-f]{6}$/i.test(getText(f, 'color') ?? '') : KNOWN.has(e.key);
    isHidden = !isIts;
    return isIts ? [e] : [{ lines: e.lines.map((l) => OURS + l) }];
  });
  // Without it, it would be an agent to talk with.
  if (!getText(f, 'mode') && !anyMode) setText(f, 'mode', 'subagent');
}

function reading(f: Frontmatter): void {
  const mode = getText(f, 'mode');
  if (mode === 'subagent') f.entries = f.entries.filter((e) => e.key !== 'mode');
  const lines = (mode ? [] : [`${ITS_MODE}: any`]).concat(
    f.entries.flatMap((e) => {
      if (e.key === 'tools' && isMap(e.lines)) return rekeyed(e, ITS_TOOLS).lines;
      // After a space, a "#" is a comment.
      const [, model, effort] = (e.key === 'model' && /^([^#\s]+)(?:#(\S+))?(?:\s+#.*)?$/.exec(getText(f, 'model') ?? '')) || [];
      if (model) return [`${RUNS_WITH.model}: ${model}`, ...(effort ? [`${RUNS_WITH.effort}: ${effort}`] : [])];
      return e.lines.map((l) => (l.startsWith(OURS) ? l.slice(OURS.length) : l));
    }),
  );
  f.entries = lines.length ? parseFrontmatter(`---\n${lines.join('\n')}\n---\n`).entries : [];
}

/** It looks in Claude's folders and in .agents for skills, but not for subagents. */
export const opencodeFiles: CopyFiles = {
  ending: '.md',
  project: '.opencode',
  personal: (p) => p.opencodeHome,
  names: [],
  inWords: ['skills', 'tools'],
  reading,
  writing,
  copy: (a) => ({
    file: `${a.name}.md`,
    text: markdown(a, instructions(a, opencodeFiles), (f) => {
      if (a.by?.agent === 'opencode') {
        if (a.by.model) setText(f, RUNS_WITH.model, a.by.model);
        if (a.by.effort) setText(f, RUNS_WITH.effort, a.by.effort);
      }
      writing(f);
    }),
  }),
  noHooks: 'OpenCode has no hooks that run a command. What it has for that are plugins, which are programs of their own.',
  howToWrite: `It is a subagent of OpenCode: one Markdown file. ${onlyThese('the line `mode: subagent`; and model, only if the user names one, as provider/model, such as `anthropic/claude-sonnet`')} If it should change nothing, say so there.`,
};
