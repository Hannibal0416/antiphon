// An extension of Pi that is loaded only for a conversation in Antiphon, and never written into the user's settings.
// Pi changes files and runs commands without a question, and has no subagents, no questions to the user and no commands in
// the background. So this asks Antiphon before each call, and adds these. It talks to bridge.mjs, which has started Pi, in the way in which an
// extension asks the user something: what it asks is the title, and the answer is the text.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createBashToolDefinition, getAgentDir, parseFrontmatter, SessionManager } from '@earendil-works/pi-coding-agent';

const given = JSON.parse(process.env.ANTIPHON_PI ?? '{}');

/** Resolves with the answer, or undefined if there is none, as when the user stops the turn. With null as the signal, that doesn't matter. */
async function ask(ctx, kind, about, signal = ctx.signal) {
  const text = await ctx.ui.input(JSON.stringify({ antiphon: kind, ...about }), undefined, { signal: signal ?? undefined });
  return text === undefined ? undefined : JSON.parse(text);
}

const text = (said) => ({ content: [{ type: 'text', text: said }], details: {} });
const word = (value) => (typeof value === 'string' && value ? value : undefined);
const string = (description) => ({ type: 'string', description });
const object = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });

/** The user's own subagents, in the folders that Pi's example of such an extension has for them. The project's come first. */
function agents(cwd) {
  const found = new Map();
  const folders = [];
  for (let at = cwd; ; at = dirname(at)) {
    const folder = join(at, '.pi', 'agents');
    if (existsSync(folder)) folders.push(folder);
    if (folders.length || dirname(at) === at) break;
  }
  for (const folder of [...folders, join(getAgentDir(), 'agents')]) {
    for (const file of existsSync(folder) ? readdirSync(folder) : []) {
      if (!file.endsWith('.md')) continue;
      try {
        const { frontmatter, body } = parseFrontmatter(readFileSync(join(folder, file), 'utf8'));
        const { name, description, model, effort, tools } = frontmatter;
        if (typeof name !== 'string' || typeof description !== 'string' || found.has(name)) continue;
        const list = (Array.isArray(tools) ? tools : typeof tools === 'string' ? tools.split(',') : []).map((t) => String(t).trim()).filter(Boolean);
        found.set(name, { name, description, instructions: body.trim(), tools: list, model: word(model), effort: word(effort) });
      } catch {
        // One broken file must not keep the others away.
      }
    }
  }
  return found;
}

const questionTool = {
  name: 'antiphon_question',
  label: 'Question',
  description: 'Ask the user one or more questions, and wait for the answers. Use it when you need a decision that only the user can make. The user can also answer in their own words.',
  promptSnippet: 'Ask the user a question with a few clear options',
  exposure: 'model-only',
  parameters: object(
    {
      questions: {
        type: 'array',
        minItems: 1,
        maxItems: 4,
        items: object(
          {
            question: string('The whole question'),
            options: { type: 'array', maxItems: 6, items: object({ label: string('A few words'), description: string('What it means') }, ['label']) },
            multiSelect: { type: 'boolean', description: 'Whether more than one option can be chosen' },
          },
          ['question'],
        ),
      },
    },
    ['questions'],
  ),
  async execute(_id, { questions }, signal, _update, ctx) {
    const answer = await ask(ctx, 'question', { questions }, signal);
    if (answer?.outcome !== 'accepted') return text('The user did not answer.');
    return text(questions.map(({ question: q }) => `${q}\n${[answer.answers[q] ?? '(no answer)'].flat().join(', ')}`).join('\n\n'));
  },
};

const planTool = {
  name: 'antiphon_plan',
  label: 'Plan',
  description: 'Only while plan mode is on: show the user your finished plan, and ask whether to start. If they agree, plan mode is off, and you can begin right away.',
  promptSnippet: 'In plan mode, show the finished plan and ask whether to start',
  exposure: 'model-only',
  parameters: object({ plan: string('The whole plan, as Markdown') }, ['plan']),
  async execute(_id, { plan }, signal, _update, ctx) {
    const answer = await ask(ctx, 'plan', { plan }, signal);
    return text(answer?.text ?? 'The user did not answer.');
  },
};

function subagentTool(pi, known) {
  const list = [...known.values()].map((a) => `- ${a.name}: ${a.description.replace(/\s+/g, ' ').slice(0, 300)}`);
  return {
    name: 'antiphon_subagent',
    label: 'Subagent',
    description:
      'Start a subagent: another Pi with a fresh context, which works on one task and comes back with a report. It does not see this conversation, so its prompt has to stand on its own. Several calls in one message work at the same time.' +
      (list.length ? `\n\nThe user has these for certain tasks, to be named as \`agent\`:\n${list.join('\n')}` : ''),
    promptSnippet: 'Hand a task to a subagent with a fresh context',
    exposure: 'model-only',
    executionMode: 'parallel',
    parameters: object(
      {
        description: string('A few words about the task, for the user'),
        prompt: string('The task, with all that the subagent has to know'),
        ...(known.size && { agent: { type: 'string', enum: [...known.keys()], description: 'One of the user’s subagents. Leave it out for a general one' } }),
      },
      ['description', 'prompt'],
    ),
    async execute(_id, { description, prompt, agent }, signal, _update, ctx) {
      const model = ctx.model && `${ctx.model.provider}/${ctx.model.id}`;
      const answer = await ask(ctx, 'subagent', { description, prompt, agent: known.get(agent), model, effort: pi.getThinkingLevel() }, signal);
      if (answer?.error) throw new Error(answer.error);
      return text(answer?.report ?? 'The subagent was stopped.');
    },
  };
}

/** Of what a command has printed. */
const SHOWN = 30_000;
const textOf = (content) => (content ?? []).flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
/** What stops each command in the background. */
const behind = new Map();

/** Pi's own tool for commands, which goes on with one in the background if the model or the user wants that. */
function bashTool(pi, cwd) {
  const { shellPath, shellCommandPrefix } = pi.getSettings();
  const own = createBashToolDefinition(cwd, { shellPath: shellPath?.replace(/^~(?=\/|$)/, homedir()), commandPrefix: shellCommandPrefix });
  const background = {
    type: 'boolean',
    description:
      'Do not wait for the command. Use it for what goes on and on, such as a server, and for long work next to which you can do something else. You get a message when it has ended, so do not wait for it with another command',
  };
  return {
    ...own,
    parameters: { ...own.parameters, properties: { ...own.parameters.properties, background } },
    async execute(id, { background, ...params }, signal, update, ctx) {
      const stopping = new AbortController();
      const ended = new AbortController();
      let isBehind = false;
      let isStopped = false;
      const turnStopped = () => isBehind || stopping.abort();
      signal?.addEventListener('abort', turnStopped);
      if (signal?.aborted) turnStopped();
      const shown = (u) => (isBehind ? ctx.ui.notify(JSON.stringify({ antiphon: 'output', id, text: textOf(u.content).slice(-SHOWN) })) : update?.(u));
      const running = own.execute(id, params, stopping.signal, shown, ctx).then(
        (result) => ({ result }),
        (error) => ({ error }),
      );
      const moved = new Promise((resolve) => {
        const orders = async () => {
          for (let order = background ? 'background' : undefined; ; order = await ask(ctx, 'command', { id }, ended.signal)) {
            if (order === 'background') resolve();
            else if (order === 'stop') {
              isStopped = true;
              stopping.abort();
            } else if (ended.signal.aborted) return;
          }
        };
        void orders();
      });
      const first = await Promise.race([running, moved]);
      if (first) {
        ended.abort();
        if (first.error) throw first.error;
        return first.result;
      }
      isBehind = true;
      behind.set(id, () => stopping.abort());
      void running.then(async ({ result, error }) => {
        ended.abort();
        // The conversation is closed.
        if (!behind.delete(id)) return;
        const text = (result ? textOf(result.content) : error.message).slice(-SHOWN);
        const state = isStopped ? 'stopped' : error ? 'failed' : 'completed';
        const answer = await ask(ctx, 'ended', { id, state, text }, null);
        const how = { stopped: 'was stopped by the user. Do not start it again by yourself', failed: 'has failed', completed: 'has ended' }[state];
        const content = `<antiphon_tools>This command in the background ${how}: ${JSON.stringify(params.command)}. It printed:\n\n${text}</antiphon_tools>`;
        pi.sendMessage({ customType: 'antiphon', content, display: true }, { triggerTurn: !isStopped && !!answer?.wakes });
      });
      return {
        content: [
          {
            type: 'text',
            text: 'The command goes on in the background. You get a message when it has ended. Do not wait for it, and do not start it again. Go on with the rest of the work, or end your turn.',
          },
        ],
        details: { antiphon: { background: id } },
      };
    },
  };
}

/** Pi replaces variables and runs commands in the environment of a server. Here it is meant as it is. */
const literal = (value) => value.replaceAll('$', '$$$$').replace(/^!/, '$!');

export default function (pi) {
  let ready;
  /** It also says that everything below is in place. Without that, no turn begins. */
  const begin = async (ctx) => {
    const { servers } = await ask(ctx, 'ready', { session: ctx.sessionManager.getSessionId() }, null);
    for (const { name, command, args, env } of servers) {
      pi.registerMcpServer(name, { command, args, env: Object.fromEntries(env.map((e) => [e.name, literal(e.value)])), exposure: 'direct' });
    }
  };
  pi.on('session_start', (_event, ctx) => {
    // Pi only reads answers once this is over.
    ready = begin(ctx);
    ready.catch(() => {}); // the first turn fails with it
    if (given.only === 'none' || given.only === 'files') return;
    pi.registerTool(questionTool);
    if (given.isSubagent) return;
    pi.registerTool(planTool);
    if (given.only !== 'helper') pi.registerTool(subagentTool(pi, agents(ctx.cwd)));
  });

  const isBuiltIn = (tool) => pi.getAllTools().find((t) => t.name === tool)?.sourceInfo?.source === 'builtin';
  let bashIsOurs = false;
  // Only now it is known whether another extension brings a tool of this name, which then counts.
  pi.on('before_agent_start', async (_event, ctx) => {
    await ready;
    if (bashIsOurs || given.isSubagent || given.only === 'none' || given.only === 'files') return;
    if (!isBuiltIn('bash') || !pi.getActiveTools().includes('bash')) return;
    bashIsOurs = true;
    pi.registerTool(bashTool(pi, ctx.cwd));
  });
  pi.on('session_shutdown', (_event, ctx) => {
    ctx.ui.notify(JSON.stringify({ antiphon: 'closing' }));
    const all = [...behind.values()];
    behind.clear();
    for (const stop of all) stop();
  });

  pi.on('tool_call', async (event, ctx) => {
    const { toolName: tool, toolCallId: id, input } = event;
    const isOurs = [questionTool.name, planTool.name, 'antiphon_subagent'].includes(tool);
    const isItsOwn = isBuiltIn(tool) || (tool === 'bash' && bashIsOurs);
    const answer = await ask(ctx, 'call', { id, tool, input, isOurs, isItsOwn });
    if (!answer?.allowed) return { block: true, reason: answer?.reason ?? 'The user stopped this.' };
    // The file that the user was asked about, however the model has written it.
    if (answer.path !== undefined) input.path = answer.path;
    return undefined;
  });

  pi.registerCommand('antiphon-sessions', {
    description: 'Used by Antiphon',
    handler: async (args, ctx) => {
      const isAll = args.trim() === 'all';
      const dir = ctx.sessionManager.getSessionDir() || undefined;
      const found = isAll ? await SessionManager.listAll() : await SessionManager.list(ctx.cwd, dir);
      const sessions = found
        .filter((s) => s.messageCount)
        .map(({ id, cwd, name, firstMessage, modified }) => ({ id, cwd, title: name || firstMessage.slice(0, 500), modified: modified.toISOString() }));
      await ask(ctx, 'sessions', { sessions });
    },
  });
}
