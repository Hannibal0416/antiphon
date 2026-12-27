import type { AgentsApi, HookInfo } from '@antiphon/shared/library/api';

/** How one is written that is kept in the folder of the agent it runs with. */
export interface OwnFile {
  name: string;
  file: string;
  format: string;
  /** Written like one for Claude Code, so the usual explanation holds. */
  usual: boolean;
}

type Request = Parameters<AgentsApi['agents.chat']>[0];

const YOURSELF = 'Do this yourself, even if you lead an agent team.';

/** Who makes it with the user in the chat. */
export interface Maker {
  /** What it asks the user with. */
  ask: string;
  /** Claude has a skill for this, and knows Claude Code's settings. */
  claude: boolean;
}
export const makerOf = ({ leads }: { leads: { ask: string; claudeTools: boolean } }): Maker => ({ ask: leads.ask, claude: leads.claudeTools });
export const CLAUDE_MAKES: Maker = { ask: 'the AskUserQuestion tool', claude: true };

/** What the agent is told when the user wants to make or improve an agent or a skill in the chat. */
export function chatRequest(p: Request, o: { name?: string; dir: string; own?: OwnFile; forWorkflow?: boolean }, by = CLAUDE_MAKES): { text: string; note: string } {
  const idea = p.idea.trim();
  const what = p.what === 'agent' ? 'an agent' : 'a skill';
  const start = o.name ? `Let's improve the ${p.what} ${o.name}` : `Help me create ${what}`;
  const text = idea ? `${start}: ${idea}` : `${start}.`;
  const target = p.file
    ? `The ${p.what} is in ${p.file}. Read it first, and change that file. Keep the settings the user doesn't want changed.`
    : p.what === 'agent'
      ? `Save it as ${o.own?.file ?? `${o.dir}/<name>.md`}. The name has only lower case letters, digits and dashes. Don't overwrite a file that is already there.`
      : `Save it as ${o.dir}/<name>/SKILL.md, with any scripts or reference files next to it. Don't overwrite a skill that is already there.`;
  const parts = [
    o.forWorkflow
      ? `How to create ${what} for the workflow you are making with the user. ${YOURSELF}`
      : `The user pressed a button to ${o.name ? 'improve' : 'create'} ${o.name ? `the ${p.what} ${o.name}` : what} with you in this conversation. ${YOURSELF}`,
    by.claude
      ? 'Use the skill called skill-creator (its name may have a prefix, such as anthropic-skills:skill-creator). If there is none, say in one sentence that it can be installed with /plugin install skill-creator@claude-plugins-official, and go on in the same way without it: understand the goal, ask, draft, try it out, improve.'
      : 'Understand the goal first, then ask, draft, and improve it together.',
  ];
  if (p.what === 'agent') {
    if (o.own) parts.push(`The user wants this subagent to always run with ${o.own.name}, so it is kept only in that agent's folder. ${o.own.format}`);
    parts.push(
      ...(by.claude ? ['That skill is written for skills, but this is a subagent, so use only its way of working. Do not create a SKILL.md and do not package anything.'] : []),
      ...(o.own && !o.own.usual
        ? []
        : [
            `A subagent is one Markdown file. Between --- lines at the top it has: name; description (when to give it work; the agent that leads decides by this text, so make it specific); and optionally ${
              by.claude
                ? 'model (haiku, sonnet, opus), effort (low, medium, high, xhigh, max), tools (separated by commas; leave it out for all tools), skills, color, and for special needs hooks, permissionMode, disallowedTools, mcpServers, memory or maxTurns'
                : 'tools (separated by commas, from Read, Grep, Glob, Edit, Write, Bash, WebFetch, WebSearch; leave it out for all tools). Do not add a model'
            }. Below that are its instructions.`,
          ]),
      'It does not see the conversation, so its instructions must stand on their own and say what to report back. Give it only the tools it needs.',
    );
  }
  if (p.what === 'skill' && !by.claude)
    parts.push(
      'A skill is a folder with a SKILL.md. Between --- lines at the top it has: name (the same as the folder: lower case letters, digits and dashes) and description (what it is for and when to use it; an agent decides by this text). Below that is what to do, as short as it can be.',
    );
  parts.push(
    target,
    `Ask what you need to know with ${by.ask}, a few short questions at a time, and skip what is already clear. Show the user the draft and get their OK before you save it. Then offer to try it on a small example` +
      (p.what === 'agent'
        ? ': give another subagent these instructions, because the new agent can only be started from the next message on.'
        : '. Keep it light: larger evaluations only if the user wants them.'),
  );
  if (p.draft) parts.push(`The user had already filled in this much:\n${JSON.stringify(p.draft, null, 1)}`);
  return { text, note: noteOf(parts) };
}

const noteOf = (parts: string[]) => `<create_request>${parts.join('\n\n').replaceAll('</create_request>', '')}</create_request>`;

/** What the agent is told when the user wants to make or improve a hook in the chat. */
export function hookRequest(p: { idea: string; hook?: HookInfo }, file: string, forWorkflow = false, by = CLAUDE_MAKES): { text: string; note: string } {
  const idea = p.idea.trim();
  const start = p.hook ? `Let's improve the ${p.hook.event} hook` : 'Help me create a hook';
  return {
    text: idea ? `${start}: ${idea}` : `${start}.`,
    note: noteOf([
      forWorkflow
        ? `How to create a Claude Code hook for the workflow you are making with the user. ${YOURSELF}`
        : `The user pressed a button to ${p.hook ? 'improve' : 'create'} a Claude Code hook with you in this conversation. ${YOURSELF}`,
      p.hook
        ? `The hook is in ${p.hook.file}: ${JSON.stringify({ event: p.hook.event, matcher: p.hook.matcher, run: p.hook.run })}. Read the file first, and change only this hook and the script it runs.`
        : `Add it under "hooks" in the settings file ${file}. Create the file if it isn't there; keep everything else that is in it.`,
      'The shape in a settings file is {"hooks":{"<event>":[{"matcher":"<tools, such as Edit|Write; leave it out for all>","hooks":[{"type":"command","command":"<shell command>"}]}]}}. The command gets JSON about the event on its standard input. In PreToolUse, exit code 2 stops the tool and shows Claude the error output. If you are not sure about an event or its data, look it up at https://code.claude.com/docs/en/hooks.',
      'Longer commands go in a script: in a project under .claude/hooks, called as "$CLAUDE_PROJECT_DIR"/.claude/hooks/<name>.sh and made executable. A hook runs by itself, without asking, so keep it fast and do nothing that can lose work.',
      `Ask what you need to know with ${by.ask}, and skip what is already clear. Show the user the hook and get their OK before you save it. Try the command with sample input before that. It works from the next message on.`,
    ]),
  };
}

/** What the agent is told when the user wants to make or improve a slash command in the chat. */
export function commandRequest(p: { idea: string; file?: string }, o: { name?: string; dir: string }, by = CLAUDE_MAKES): { text: string; note: string } {
  const idea = p.idea.trim();
  const start = o.name ? `Let's improve the command /${o.name}` : 'Help me create a slash command';
  return {
    text: idea ? `${start}: ${idea}` : `${start}.`,
    note: noteOf([
      `The user pressed a button to ${o.name ? `improve the slash command /${o.name}` : 'create a slash command'} with you in this conversation. ${YOURSELF}`,
      p.file
        ? `The command is in ${p.file}. Read it first, and change that file. Keep the settings the user doesn't want changed.`
        : `Save it as ${o.dir}/<name>.md. The name has only lower case letters, digits and dashes. Don't overwrite a file that is already there, and don't take the name of a skill.`,
      'It is a Markdown file: between --- lines a description and, if something is typed after the command, an argument-hint in quotes; below that, what you should do, as short as it can be. $ARGUMENTS stands for what is typed after the command, @path adds a file, and !`command` runs a shell command each time and adds its output. For !`command`, allowed-tools has to allow it, such as Bash(git status:*). Use it only for commands that change nothing.',
      'If the work needs several agents in steps, say that a workflow fits better and can be made on the Workflows page.',
      `Ask what you need to know with ${by.ask}, and skip what is already clear. Show the user the draft and get their OK before you save it. It can be used from the next message on.`,
    ]),
  };
}
