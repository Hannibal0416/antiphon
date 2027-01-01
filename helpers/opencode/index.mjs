// A plugin of OpenCode that is loaded only for a conversation in Antiphon, and never written into the user's settings.
// OpenCode changes files and runs commands without a question, unless its settings say otherwise. So this turns its "allow"
// into a question, which Antiphon answers or passes on to the user. It never allows anything that OpenCode would not.
import { open } from 'node:fs/promises';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { onlyLooks } from '../grok/onlyLooks.mjs';

/** What only looks at things, or asks the user itself. What a subagent does is asked about when it does it. */
const LOOKS = new Set(['read', 'glob', 'grep', 'skill', 'question', 'subagent', 'external_directory', 'opencode_list_mcp_resources', 'opencode_read_mcp_resource']);
/** These ask by themselves before they do anything. In a script, each thing that it does is asked about. */
const ASKS_ITSELF = new Set([...LOOKS, 'edit', 'write', 'patch', 'shell', 'websearch', 'execute']);
/** Antiphon's own servers, and those of a workflow. Otherwise their tools could only be used from within a script. */
const OURS = /^(?:antiphon|workflow)-/;
/** What a conversation may do that has only a part of the tools. */
const ONLY = {
  none: () => false,
  files: (action) => ['read', 'glob', 'grep'].includes(action),
  helper: (action) => action !== 'subagent',
};
const may = ONLY[process.env.ANTIPHON_OPENCODE_ONLY] ?? (() => true);

/** How long nothing may happen before everything counts as done. A report of a subagent wakes the main agent a moment later. */
const QUIET_MS = 150;
/** A message that waits for the agent should have woken it by then. */
const WAKES_MS = 2000;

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
    const family = this.family(root);
    if (family.some((id) => this.running.has(id) || this.jobs.has(id))) return false;
    return ![...this.waiting.values()].some((w) => family.includes(w.session) && now - w.since < WAKES_MS);
  }

  /** Returns a session that must not go on. */
  heard({ type, data = {} }) {
    const { sessionID: id } = data;
    switch (type) {
      case 'session.created':
        if (data.parentID) this.parents.set(id, data.parentID);
        break;
      case 'session.execution.started':
        this.running.add(id);
        this.changed = Date.now();
        // A subagent that was stopped with it would wake the main agent.
        return this.stopped.has(this.root(id)) ? id : undefined;
      case 'session.execution.succeeded':
      case 'session.execution.failed':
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
const MAX_SHELLS = 200;

/** What the commands print and how they end. The agent is told that itself, but not whoever follows the conversation. */
class Shells {
  all = new Map();

  async heard({ type, data }) {
    if (type === 'shell.created') {
      this.all.set(data.info.id, { file: data.info.file, state: 'running' });
      if (this.all.size > MAX_SHELLS) this.all.delete(this.all.keys().next().value);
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
const requests = (ctx, sessions, shells) => ({
  /** Answers when the conversation has nothing more to do by itself. */
  async quiet({ session }) {
    while (!sessions.isQuiet(session)) await sleep(50);
  },
  /** The protocol only stops the main agent, and its subagents would go on. */
  async stop({ session }) {
    sessions.stopped.add(session);
    const open = sessions.family(session).filter((id) => sessions.running.has(id) || sessions.jobs.has(id));
    await Promise.all(open.map((id) => ctx.session.interrupt({ sessionID: id }).catch(() => {})));
  },
  /** What became of a command in the background. */
  shell: ({ id }) => shells.look(id),
});

function connect(address, answer) {
  const antiphon = net.connect(address);
  const send = (m) => antiphon.write(`${JSON.stringify(m)}\n`);
  antiphon.on('error', () => {}); // without it, the questions are still asked
  antiphon.unref?.();
  createInterface({ input: antiphon }).on('line', async (line) => {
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

export default {
  id: 'antiphon',
  async setup(ctx) {
    /** The commands of calls that have not been asked about yet. A question only has their parts. */
    const commands = new Map();
    /** Calls that were asked about here, because their tool may not ask. */
    const asked = new Set();

    await ctx.permission.hook('evaluate', (e) => {
      if (!may(e.action)) {
        e.effect = 'deny';
        e.message = 'This is not available in this conversation.';
        return;
      }
      const call = e.source?.id;
      if (e.effect !== 'allow' || LOOKS.has(e.action) || asked.has(`${call} ${e.action}`)) return;
      if (e.action === 'shell' && [commands.get(call), ...e.resources].every(onlyLooks)) return;
      e.effect = 'ask';
      // A question from within a script only has the script, so what it is really about goes along.
      e.message = JSON.stringify({ antiphon: { action: e.action, resources: e.resources, input: e.metadata?.input ?? e.metadata } });
    });

    await ctx.tool.hook('execute.before', async (e) => {
      if (e.tool === 'shell' && !e.codemode) commands.set(e.id, e.input?.command);
      const namespace = e.info?.options?.namespace;
      if (ASKS_ITSELF.has(e.tool) || (await isServer(ctx, namespace))) return;
      // A tool of another plugin may ask, or not.
      const action = e.info?.options?.permission ?? e.tool;
      await ctx.permission.assert({ sessionID: e.sessionID, agent: e.agent, action, resources: ['*'], metadata: { input: e.input }, source: { type: 'tool', messageID: e.messageID, id: e.id } });
      asked.add(`${e.id} ${action}`);
    });
    await ctx.tool.hook('execute.after', (e) => {
      commands.delete(e.id);
      for (const key of asked) if (key.startsWith(`${e.id} `)) asked.delete(key);
    });

    await ctx.mcp.transform((servers) => {
      for (const [name] of servers.list()) if (OURS.test(name)) servers.update(name, (s) => void (s.codemode = false));
    });

    const sessions = new Sessions();
    const shells = new Shells();
    void (async () => {
      for await (const event of ctx.event.subscribe()) {
        const id = sessions.heard(event);
        void shells.heard(event);
        if (id) void ctx.session.interrupt({ sessionID: id }).catch(() => {});
      }
    })().catch(() => {});

    // Last, because it says that everything above is in place.
    const address = process.env.ANTIPHON_OPENCODE;
    if (address) connect(address, requests(ctx, sessions, shells))({ ready: true });
  },
};

/** OpenCode itself asks about the tools of MCP servers. */
async function isServer(ctx, namespace) {
  if (!namespace) return false;
  const { data } = await ctx.mcp.list({});
  return data.some((s) => s.name.replace(/[^\w-]/g, '_') === namespace);
}
