// A plugin of OpenCode that is loaded only for a conversation in Antiphon, and never written into the user's settings.
// OpenCode changes files and runs commands without a question, unless its settings say otherwise. So this turns its "allow"
// into a question, which Antiphon answers or passes on to the user. It never allows anything that OpenCode would not.
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { onlyLooks } from '../grok/onlyLooks.mjs';

/** What only looks at things, or asks the user itself. What a subagent does is asked about when it does it. */
const LOOKS = new Set(['read', 'glob', 'grep', 'skill', 'question', 'subagent', 'external_directory', 'opencode_list_mcp_resources', 'opencode_read_mcp_resource']);
/** OpenCode's own tools that ask by themselves before they do anything. In a script, each thing that it does is asked about. */
const ASKS_ITSELF = new Set(
  [...LOOKS, 'edit', 'write', 'patch', 'shell', 'websearch', 'execute'].concat(
    ['session_rename', 'session_create', 'session_move', 'worktree_create', 'worktree_remove'].map((name) => `opencode_${name}`),
  ),
);
/** Those that never ask, because they only look. */
const ONLY_LOOKS = new Set(['opencode_models', 'opencode_worktree_list', 'opencode_list_mcp_events', 'automation_list']);
/** Antiphon's own servers, and those of a workflow. Otherwise their tools could only be used from within a script. */
const OURS = /^(?:antiphon|workflow)-/;
/** What a conversation may do that has only a part of the tools. */
const ONLY = {
  none: () => false,
  files: (action) => ['read', 'glob', 'grep'].includes(action),
  helper: (action) => action !== 'subagent',
};
const only = process.env.ANTIPHON_OPENCODE_ONLY;
const may = ONLY[only] ?? (() => true);
const NOT_HERE = 'This is not available in this conversation.';
/** Describes the input of OpenCode's own tools. Found by one of them, which nobody has a reason to replace. */
let itsSchema;
/** A plugin of the user can put a tool of its own in the place of OpenCode's, which then may not ask. It describes its input in another way. */
const isItsOwn = (tool) => !!itsSchema && tool?.input?.ast?.constructor === itsSchema;

/** How long nothing may happen before everything counts as done. A report of a subagent wakes the main agent a moment later. */
const QUIET_MS = 150;
/** A message that waits for the agent should have woken it by then. */
const WAKES_MS = 2000;
/** How long loading the plugins again may take. */
const DEAF_MS = 10_000;

/** Whether the sessions are at work, by what OpenCode says about them. */
class Sessions {
  parents = new Map();
  running = new Set();
  /** Subagents that are not done, also while they wait for something in the background. */
  jobs = new Set();
  /** Messages that an agent doesn't have yet, with the time. */
  waiting = new Map();
  /** Conversations that the user has stopped, and said nothing in since. */
  stopped = new Set();
  /** Why the main agent ended last, if it failed. */
  failed = new Map();
  /** How many are told what happens. OpenCode loads its plugins again when its settings change. */
  listening = 0;
  changed = Date.now();

  family(root) {
    const all = [root];
    for (const id of all) for (const [child, parent] of this.parents) if (parent === id) all.push(child);
    return all;
  }

  root(id) {
    for (let parent = this.parents.get(id); parent; parent = this.parents.get(id)) id = parent;
    return id;
  }

  isQuiet(root) {
    const now = Date.now();
    if (now - this.changed < QUIET_MS) return false;
    // Nobody would hear of the end.
    if (!this.listening && now - this.changed > DEAF_MS) return true;
    const family = this.family(root);
    if (family.some((id) => this.running.has(id) || this.jobs.has(id))) return false;
    return ![...this.waiting.values()].some((w) => family.includes(w.session) && now - w.since < WAKES_MS);
  }

  async stopAll(interrupt) {
    await Promise.all([...new Set([...this.running, ...this.jobs])].map((id) => interrupt(id).catch(() => {})));
    this.running.clear();
    this.jobs.clear();
    this.changed = Date.now();
  }

  /** Returns `stop` for a session that must not go on, and `woke` for a main one that has begun. */
  heard({ type, data = {} }) {
    const { sessionID: id } = data;
    switch (type) {
      case 'session.created':
        if (data.parentID) this.parents.set(id, data.parentID);
        break;
      case 'session.execution.started':
        this.running.add(id);
        this.failed.delete(id);
        this.changed = Date.now();
        // A subagent that was stopped with it would wake the main agent.
        if (this.stopped.has(this.root(id))) return { stop: id };
        return this.parents.has(id) ? undefined : { woke: id };
      case 'session.execution.failed':
        this.failed.set(id, data.error?.message ?? 'it failed');
        this.running.delete(id);
        break;
      case 'session.execution.succeeded':
      case 'session.execution.interrupted':
        this.running.delete(id);
        break;
      case 'session.inbox.enqueued':
        if (data.item?.type === 'user' && !this.parents.has(id)) this.stopped.delete(id);
        this.waiting.set(data.inboxID, { session: id, since: Date.now() });
        break;
      case 'session.inbox.delivered':
      case 'session.inbox.cancelled':
        this.waiting.delete(data.inboxID);
        break;
      case 'experimental.job.updated':
        if (data.info?.kind !== 'subagent') return undefined;
        if (data.info.status === 'running') this.jobs.add(data.info.childSessionID);
        else this.jobs.delete(data.info.childSessionID);
        break;
      default:
        return undefined;
    }
    this.changed = Date.now();
    return undefined;
  }
}

/** How much of what a command printed is shown, and how many commands are remembered. */
const SHOWN = 30_000;
const MAX_KEPT = 200;

/** What the commands print and how they end. The agent is told that itself, but not whoever follows the conversation. */
class Shells {
  all = new Map();

  async heard({ type, data }) {
    if (type === 'shell.created') {
      this.all.set(data.info.id, { file: data.info.file, state: 'running' });
      if (this.all.size > MAX_KEPT) this.all.delete(this.all.keys().next().value);
    } else if (type === 'shell.exited') {
      const shell = this.all.get(data.id);
      if (!shell) return;
      // The file can be gone soon.
      shell.text = await end(shell.file);
      shell.state = data.status === 'killed' ? 'stopped' : data.exit === 0 ? 'completed' : 'failed';
    }
  }

  async look(id) {
    const shell = this.all.get(id);
    if (!shell) return null;
    return { state: shell.state, text: shell.text ?? (await end(shell.file)) };
  }
}

/** The last part of a file, or undefined if it can't be read. */
async function end(file) {
  const handle = await open(file).catch(() => undefined);
  try {
    const { size } = await handle.stat();
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(Math.min(size, SHOWN)), 0, undefined, Math.max(0, size - SHOWN));
    return buffer.toString('utf8', 0, bytesRead);
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What Antiphon can ask for. */
const requests = ({ sessions, shells, calls, now }) => ({
  /** Answers when the conversation has nothing more to do by itself, with what went wrong at the end. */
  async quiet({ session }) {
    while (!sessions.isQuiet(session)) await sleep(50);
    const wrong = sessions.failed.get(session);
    sessions.failed.delete(session);
    return wrong;
  },
  /** The protocol only stops the main agent, and its subagents would go on. */
  async stop({ session }) {
    sessions.stopped.add(session);
    const open = sessions.family(session).filter((id) => sessions.running.has(id) || sessions.jobs.has(id));
    await Promise.all(open.map((id) => now.ctx.session.interrupt({ sessionID: id }).catch(() => {})));
  },
  /** What became of a command in the background. */
  shell: ({ id }) => shells.look(id),
  /** Whether a person has to answer a question of ours, whatever the mode, because a policy says so. OpenCode decides that after we were asked. */
  async reserved({ question }) {
    const { ctx, sessionID } = calls.questions.get(question);
    const found = (await ctx.permission.list({ sessionID })).find((r) => r.message?.startsWith('{') && JSON.parse(r.message).antiphon?.question === question);
    return !found || !!found.metadata?.required;
  },
});

function connect(address, answer) {
  const antiphon = net.connect(address);
  const send = (m) => antiphon.write(`${JSON.stringify(m)}\n`);
  antiphon.on('error', () => {}); // without it, the questions are still asked
  antiphon.unref?.();
  const lines = createInterface({ input: antiphon });
  lines.on('error', () => {}); // it passes on those of the socket
  lines.on('line', async (line) => {
    const { id, method, params } = JSON.parse(line);
    try {
      if (!Object.hasOwn(answer, method)) throw new Error(`there is no ${method}`);
      send({ id, result: (await answer[method](params)) ?? null });
    } catch (err) {
      send({ id, error: err instanceof Error ? err.message : String(err) });
    }
  });
  return send;
}

/** The calls that are under way, and the questions about them. */
class Calls {
  /** Those of OpenCode's own shell. */
  commands = new Map();
  /** Scripts, and what they have called. A question only says from which script it is. */
  scripts = new Set();
  nested = new Map();
  /** Where each question of ours was asked. */
  questions = new Map();
  count = 0;

  began(e) {
    const { id, tool, input, messageID, codemode, info } = e;
    if (codemode) this.nested.set(id, { tool, input, messageID, action: info?.options?.permission ?? tool });
    else if (tool === 'execute' && isItsOwn(info)) this.scripts.add(id);
    else if (tool === 'shell' && isItsOwn(info)) this.commands.set(id, input?.command);
  }

  ended({ id }) {
    for (const all of [this.commands, this.scripts, this.nested]) all.delete(id);
  }

  /** What a question from a script can be about. Calls at the same time can't always be told apart. */
  from({ source, action, resources }) {
    const all = [...this.nested.values()].filter((c) => c.messageID === source?.messageID && c.action === action);
    return action === 'shell' ? all.filter((c) => resources.every((part) => String(c.input?.command).includes(part))) : all;
  }

  onlyLook(e) {
    const commands = this.scripts.has(e.source?.id) ? this.from(e).map((c) => c.input?.command) : [this.commands.get(e.source?.id)];
    return commands.length > 0 && [...commands, ...e.resources].every(onlyLooks);
  }

  /** `isOurs`: OpenCode would not ask this by itself. `tool`: the one of a plugin that it is about. */
  question(ctx, e, isOurs, tool) {
    const question = ++this.count;
    this.questions.set(question, { ctx, sessionID: e.sessionID });
    if (this.questions.size > MAX_KEPT) this.questions.delete(this.questions.keys().next().value);
    const { files, required: _, antiphon: _here, tool: _tool, ...known } = e.metadata ?? {};
    const calls = this.scripts.has(e.source?.id) ? this.from(e) : [];
    const input = known.input ?? (Object.keys(known).length ? known : calls.length > 1 ? { 'one of these': calls.map((c) => c.input) } : calls[0]?.input);
    // Files come with the question, as what would change in them.
    return JSON.stringify({ antiphon: { question, isOurs, tool, action: e.action, resources: e.resources, ...(!files?.length && { input }) } });
  }
}

/** Kept while OpenCode loads this again, which it does in the middle of a turn when its settings change. */
const state = (globalThis[Symbol.for('antiphon')] ??= { sessions: new Sessions(), shells: new Shells(), calls: new Calls(), now: {}, send: undefined });

export default {
  id: 'antiphon',
  async setup(ctx) {
    const { sessions, shells, calls } = state;
    // The folder of the conversation comes first. A subagent can work in another one.
    const { directory } = ctx.location ?? {};
    if (!state.now.ctx || state.now.directory === directory) Object.assign(state.now, { ctx, directory });
    /** In a question that is asked here, and not by the tool itself. */
    const here = randomUUID();

    const tools = await ctx.tool.list({});
    itsSchema = (tools.data ?? tools).find((x) => (x.id ?? x.name) === 'opencode_models')?.input?.ast?.constructor;

    await ctx.permission.hook('evaluate', (e) => {
      const isHere = e.metadata?.antiphon === here;
      if (!may(e.action) || (only && only !== 'helper' && isHere)) {
        e.effect = 'deny';
        e.message = NOT_HERE;
        return;
      }
      if (e.action === 'opencode_session_move') {
        e.effect = 'deny';
        e.message = 'The folder of this conversation is fixed in Antiphon. Work in the other folder with absolute paths.';
        return;
      }
      if (e.effect === 'ask') {
        // From within a script, OpenCode itself doesn't say what it asks about.
        if (calls.scripts.has(e.source?.id)) e.message ??= calls.question(ctx, e, false, isHere ? e.metadata.tool : undefined);
        return;
      }
      if (e.effect !== 'allow' || (!isHere && LOOKS.has(e.action))) return;
      if (e.action === 'shell' && !isHere && calls.onlyLook(e)) return;
      e.effect = 'ask';
      e.message = calls.question(ctx, e, true, isHere ? e.metadata.tool : undefined);
    });

    await ctx.tool.hook('execute.before', async (e) => {
      calls.began(e);
      const namespace = e.info?.options?.namespace;
      if (isItsOwn(e.info)) {
        if (ASKS_ITSELF.has(e.tool)) return;
        if (ONLY_LOOKS.has(e.tool)) {
          if (may(e.tool)) return;
          throw new Error(NOT_HERE);
        }
      } else if (await isServer(ctx, namespace)) return;
      // A tool of another plugin may ask, or not.
      if (!may(e.tool)) throw new Error(NOT_HERE);
      const source = { type: 'tool', messageID: e.messageID, id: e.id };
      await ctx.permission.assert({
        sessionID: e.sessionID,
        agent: e.agent,
        action: e.info?.options?.permission ?? e.tool,
        resources: ['*'],
        metadata: { input: e.input, tool: e.tool, antiphon: here },
        source,
      });
    });
    await ctx.tool.hook('execute.after', (e) => calls.ended(e));

    await ctx.mcp.transform((servers) => {
      for (const [name] of servers.list()) if (OURS.test(name)) servers.update(name, (s) => void (s.codemode = false));
    });

    void (async () => {
      sessions.listening++;
      for await (const event of ctx.event.subscribe()) {
        const { stop, woke } = sessions.heard(event) ?? {};
        void shells.heard(event);
        if (stop) void ctx.session.interrupt({ sessionID: stop }).catch(() => {});
        if (woke) state.send?.({ woke });
      }
    })()
      .catch(() => {})
      .finally(() => {
        sessions.listening--;
        sessions.changed = Date.now();
      });

    // Last, because it says that everything above is in place.
    const address = process.env.ANTIPHON_OPENCODE;
    if (address && !state.send) {
      state.send = connect(address, requests(state));
      state.send({ ready: true });
    }
    // Scripts would go on without a question until this is loaded again, and nobody would hear of their end.
    return async () => {
      if (state.now.ctx !== ctx) return;
      await sessions.stopAll((sessionID) => ctx.session.interrupt({ sessionID }));
    };
  },
};

/** OpenCode itself asks about the tools of MCP servers. */
async function isServer(ctx, namespace) {
  if (!namespace) return false;
  const { data } = await ctx.mcp.list({});
  return data.some((s) => s.name.replace(/[^\w-]/g, '_') === namespace);
}
