import { z } from 'zod';
import { askTool } from '../../assistants/askTool';
import { boardTools } from '../../board/boardTools';
import { suggestWorkflows } from '../../workflows/helper';
import { workflowTools } from '../../workflows/workflowTools';
import { errMessage } from '../../util';
import { HELPER_AGENTS, START_FENCE, type AgentId } from '@antiphon/shared/agents/common/abilities';
import type { PermissionReply, PermissionRequest, SessionOptions } from './agent';
import { permissionRequest } from './toolText';
import type { AgentTool } from './tools';

/**
 * This extension's tools, for an agent that has them all in one place: from an MCP server, or, where an organization
 * forbids those, by writing calls into its reply. Claude has them in servers of its own, with shorter names.
 */
export function ourTools({ board, workflows, assistants, memory, browser }: Pick<SessionOptions, 'board' | 'workflows' | 'assistants' | 'memory' | 'browser'>, lead: AgentId): AgentTool[] {
  const named = (group: string, tools: AgentTool[]) => tools.map((t) => ({ ...t, name: `${group}_${t.name}` }));
  return [
    ...(workflows ? named('workflows', workflowTools(workflows, lead)) : []),
    ...(board ? named('board', boardTools(board)) : []),
    ...(assistants ? [askTool(assistants)] : []),
    ...(memory ? named('memory', [memory]) : []),
    ...(browser ? named('browser', browser) : []),
  ];
}

/** The user sees what is saved, and says yes. The others only look, or change what the user has agreed to or can see. */
export const asksFirst = (tool: string) => tool === 'workflows_save';

export const SAID_NO = 'The user said no.';
export const NOT_NOW = 'Read-only mode is on, so nothing is saved. Tell the user, and do not try it in another way.';

/** Whether the user agrees to a call that asks first. */
export const allowed = async (tool: string, input: Record<string, unknown>, ask: (request: PermissionRequest) => Promise<PermissionReply>): Promise<boolean> =>
  (await ask(permissionRequest(claudeName(tool), input))).answer !== 'no';

/** As Claude's tools are called, which the pages and the questions to the user know. */
export function claudeName(tool: string): string {
  if (tool === 'ask') return 'mcp__assistants__ask';
  const [, group, name] = /^(workflows|board|memory|browser)_(.+)$/.exec(tool) ?? [];
  return group ? `mcp__${group}__${name}` : tool;
}

const tagged = (text: string) => `<antiphon_tools>${text.replaceAll('</antiphon_tools>', '<\\/antiphon_tools>')}</antiphon_tools>`;

/** What is left out of the description of an input: it says nothing to an agent. */
const NOISE = new Set(['$schema', 'additionalProperties', 'minimum', 'maximum']);
const inputOf = (t: AgentTool) => JSON.stringify(z.toJSONSchema(t.input), (key, value) => (NOISE.has(key) ? undefined : value));

/** One of the user's subagents that always works with another program than the one that leads. */
interface Other {
  ref: string;
  description: string;
  by?: { agent: AgentId; model: string; effort: string };
}
const MAX_SHOWN = 40;

/** Claude Code makes suggestions itself. The others write one down, and `StartBlocks` takes it out of the reply. */
export const SUGGEST_REPLY = [
  'When you end your turn with a question to the user, or need their go-ahead, also suggest the answer they are most likely to give. Write this block at the very end of your reply, as normal text. The user does not see the block, only the answer in their text box, which they can send or ignore:',
  `${START_FENCE}\n{"suggest": "<the answer in the user's words and language, a short sentence>"}\n\`\`\``,
  'Your reply has to make sense without it, so do not mention it. Leave it out if you ask nothing, or if only the user can know the answer. Never suggest one that gives up data or safety without a warning in your reply.',
].join('\n\n');

/**
 * What an agent other than Claude is told about the tools, in the first message and whenever this changes. `server` is
 * the MCP server that has them. `others` can be started with a block in the reply, as in the brief of a workflow.
 */
export function toolsNote(tools: AgentTool[], ask: string, server: string | undefined, others: Other[], suggests = false): string {
  // Assistants have a note of their own.
  const shown = tools.filter((t) => t.name !== 'ask');
  const parts: string[] = [];
  if (shown.length) {
    parts.push(
      server
        ? `Antiphon, which shows this conversation to the user, gives you tools through the MCP server \`${server}\`: ${shown.map((t) => `\`${t.name}\``).join(', ')}.`
        : [
            'Antiphon, which shows this conversation to the user, has tools for you. You call one by writing this block into your reply, as normal text. The user does not see it:',
            `${START_FENCE}\n{"tool": "<name>", "input": {}}\n\`\`\``,
            'Then end your turn: you get the answer as the next message. Only after `board_start_card` and `board_finish_card` go on right away, because nothing comes back unless something is wrong or missing. The tools, with what goes into `input`:',
            shown.map((t) => `- \`${t.name}\`: ${t.description} Input: ${inputOf(t)}`).join('\n'),
          ].join('\n\n'),
    );
  }
  if (tools.some((t) => t.name === 'workflows_list'))
    parts.push(
      suggestWorkflows({
        list: 'workflows_list',
        use: 'workflows_use',
        ...(tools.some((t) => t.name === 'workflows_start') && { start: 'workflows_start' }),
        ask,
        never: 'as a skill or command, or by reading its file',
      }),
    );
  if (others.length) {
    const list = others.slice(0, MAX_SHOWN).map(({ ref, by, description }) => {
      const block = {
        with: by!.agent,
        agent: ref,
        ...(by!.model && { model: by!.model }),
        ...(by!.effort && { effort: by!.effort }),
        description: '<a few words>',
        prompt: '<a brief that stands on its own>',
      };
      return `- ${ref}, with ${HELPER_AGENTS[by!.agent]}: ${description.replace(/\s+/g, ' ').slice(0, 300)}\n  \`${JSON.stringify(block)}\``;
    });
    parts.push(
      `The user also has these agents, which work with another program. When the user names one, or a task fits its description, start it by writing its line as a block into your reply, and end your turn. You get its report as the next message. Do not use another agent in its place.\n\n${START_FENCE}\n<the line of the agent, with your brief>\n\`\`\`\n\n${list.join('\n')}`,
    );
  }
  if (suggests) parts.push(SUGGEST_REPLY);
  return parts.length ? tagged(parts.join('\n\n')) : '';
}

export interface TextCall {
  tool: string;
  input?: unknown;
}

interface CallHost {
  tools(): AgentTool[];
  /** Puts a call into the conversation. What is returned adds how it ended. */
  shown(tool: string, input: Record<string, unknown>): (text: string, isError: boolean) => void;
  /** Asks the user. */
  ask(request: PermissionRequest, signal: AbortSignal): Promise<PermissionReply>;
  readOnly(): boolean;
  changed(): void;
}

/** Nothing comes back from these unless the agent has to know it, so that it doesn't have to stop for them. */
const SILENT = new Set(['board_start_card', 'board_finish_card']);

/** Calls that an agent writes into its reply, because it can't be given tools. */
export class TextCalls {
  private open: Promise<string>[] = [];
  private stopping = new AbortController();
  private waits = 0;

  constructor(private readonly host: CallHost) {}

  get busy(): boolean {
    return this.waits > 0;
  }

  /** The agent ended its turn to get answers. */
  get unread(): boolean {
    return this.open.length > 0;
  }

  /** In the order in which they were written. */
  call({ tool: name, input }: TextCall): void {
    const { signal } = this.stopping;
    const before = this.open.at(-1);
    const answer = (async () => {
      await before;
      if (signal.aborted) return '';
      try {
        const text = await this.run(name, input ?? {}, signal);
        const isQuiet = SILENT.has(name) && !this.host.tools().some((t) => t.name === name && t.needsReading?.(text));
        return isQuiet ? '' : `${name} answers:\n\n${text}`;
      } catch (err) {
        return `${name} did not work: ${errMessage(err)}`;
      }
    })();
    this.waits++;
    this.host.changed();
    void answer.then(() => {
      this.waits--;
      this.host.changed();
    });
    this.open.push(answer);
  }

  private async run(name: string, input: unknown, signal: AbortSignal): Promise<string> {
    const tool = this.host.tools().find((t) => t.name === name);
    if (!tool)
      throw new Error(
        `there is no such tool. There are: ${this.host
          .tools()
          .map((t) => t.name)
          .join(', ')}`,
      );
    const read = tool.input.safeParse(input);
    if (!read.success) throw new Error(`the input is not right. ${z.prettifyError(read.error)}`);
    const ended = this.host.shown(name, read.data);
    try {
      const why = !asksFirst(name) ? undefined : this.host.readOnly() ? NOT_NOW : (await allowed(name, read.data, (r) => this.host.ask(r, signal))) ? undefined : SAID_NO;
      const text = why ?? (await tool.run(read.data));
      ended(text, false);
      return text;
    } catch (err) {
      ended(errMessage(err), true);
      throw err;
    }
  }

  /** Resolves with the answers once all are there; undefined if there is nothing to say, or the user stopped it. */
  async answers(): Promise<string | undefined> {
    const { signal } = this.stopping;
    const all = await Promise.all(this.open.splice(0));
    return signal.aborted ? undefined : all.filter(Boolean).join('\n\n') || undefined;
  }

  /** The user interrupted the agent, or left the conversation. */
  stopAll(): void {
    this.stopping.abort();
    this.stopping = new AbortController();
    this.open = [];
  }
}

export const toolAnswers = (text: string): string => tagged(`${text}\n\nGo on from here.`);
