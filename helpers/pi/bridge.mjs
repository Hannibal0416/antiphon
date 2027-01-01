// Started by Antiphon in place of Pi, and starts Pi itself. Antiphon speaks the Agent Client Protocol with its agents, and
// Pi has a protocol of its own, so this stands between them. It also has what Pi leaves to others: it asks Antiphon before
// Pi changes anything, runs subagents as further programs of Pi, and has a plan mode. What it needs to know from within Pi,
// extension.mjs tells it. Nothing of this is written into the user's settings.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onlyLooks } from '../grok/onlyLooks.mjs';

const program = process.argv[2] ?? 'pi';
/** What a conversation may do that has only a part of the tools: "none", "files" or "helper". */
const only = process.env.ANTIPHON_PI_ONLY;
const EXTENSION = fileURLToPath(new URL('extension.mjs', import.meta.url));

/** What only looks at things. Not a script of `codemode`: it can also use models that make pictures, which nothing else would ask about. */
const LOOKS = new Set(['read', 'grep', 'find', 'ls', 'tool_search', 'list_mcp_resources', 'list_mcp_resource_templates']);
const FILES = new Set(['read', 'grep', 'find', 'ls']);
const CHANGES = new Set(['edit', 'write']);

/** Not one that a protocol has a meaning for. `acpSession.ts` knows it. */
const NOT_INSTALLED = -31001;
const AUTH_REQUIRED = -32000;
const UNKNOWN = -32601;
/** How long Pi may take to end before it is stopped. */
const ENDS_MS = 2000;
/** Each is a program of its own. More wait until one is done. */
const MOST_SUBAGENTS = 8;
/** Files that are larger are not shown as what was there before. */
const MAX_FILE = 1_000_000;

const NOT_HERE = 'This is not available in this conversation.';
const NO_FILE = 'There is no file with exactly this name. Look for it first, and use the name as it is there.';
const UNASKED = "Pi goes on without Antiphon's extension, and would change files and run commands without asking you. So Antiphon has stopped it. Open the conversation again";
const ANOTHER = 'A command has opened another conversation in Pi. What is said from now on is kept in that one: you find it in the list of earlier conversations.';
const SAID_NO = 'The user said no to this call, so it did not run. Do not try the same in another way. Go on without it, or ask the user how to go on.';
const PLANS = 'Plan mode is on, so no files are changed.';
const STOPPED = 'The user stopped this subagent, so there is no report. Leave it stopped, and do not start another one for its task by yourself.';
const PLAN_NOTE = {
  on: '<antiphon_tools>Plan mode is on. Only look at things and study the task: do not change any files, and run no command that changes something. When the plan is ready, show it with the tool antiphon_plan, which asks the user whether to start.</antiphon_tools>',
  off: '<antiphon_tools>Plan mode is off again.</antiphon_tools>',
};

const fail = (message, code = -32603) => Object.assign(new Error(message), { code });
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const textOf = (content) => (typeof content === 'string' ? content : (content ?? []).flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n'));

/** Calls back with each line. Only this one character ends one: others that look like it can be in the text. */
function lines(stream, heard) {
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (more) => {
    const all = (rest + more).split('\n');
    rest = all.pop();
    for (const line of all) {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue; // not part of the protocol
      }
      try {
        heard(message);
      } catch (err) {
        // One odd message must not end everything.
        process.stderr.write(`${err.message}\n`);
      }
    }
  });
}

/** What went wrong, from what it has printed for people. Advice for the terminal comes last. */
function reasonIn(printed) {
  const all = printed
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('Hint:'));
  return all.find((l) => l.includes('Failed to load extension')) ?? all.pop();
}

/** A running Pi. */
class Pi {
  waiting = new Map();
  count = 0;
  complaints = '';
  isOver = false;

  /** `heard` gets everything but answers. `ended` is called once, with why. */
  constructor(args, { cwd, given, heard, ended }) {
    const { ELECTRON_RUN_AS_NODE: _node, ANTIPHON_PI_ONLY: _only, ...env } = process.env;
    this.child = spawn(program, ['--mode', 'rpc', '-e', EXTENSION, ...args], { cwd, env: { ...env, ANTIPHON_PI: JSON.stringify(given) }, stdio: ['pipe', 'pipe', 'pipe'] });
    this.ended = new Promise((resolve) => (this.over = resolve));
    const end = (err) => {
      if (this.isOver) return;
      this.isOver = true;
      for (const { reject } of this.waiting.values()) reject(err);
      this.waiting.clear();
      this.over();
      ended?.(err);
    };
    this.child.on('error', (err) => end(err.code === 'ENOENT' ? fail('Pi is not installed', NOT_INSTALLED) : err));
    this.child.on('close', () => end(fail(this.why || reasonIn(this.complaints) || 'Pi stopped unexpectedly')));
    this.child.stdin.on('error', () => {}); // it may end while we write
    this.child.stderr.on('data', (d) => (this.complaints = (this.complaints + d).slice(-2000)));
    lines(this.child.stdout, (m) => {
      if (m.type !== 'response') return heard(m);
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.success) {
        // What follows in the same breath must not come first.
        w?.taken?.(m.data);
        w?.resolve(m.data);
      } else w?.reject(/No API key found|\/login\b/.test(m.error) ? fail(m.error.split('\n')[0], AUTH_REQUIRED) : fail(m.error));
      return undefined;
    });
  }

  /** `taken` gets the answer before anything that Pi says after it. */
  ask(type, more = {}, taken) {
    if (this.isOver) return Promise.reject(fail('Pi has stopped'));
    const id = String(++this.count);
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject, taken });
      this.write({ id, type, ...more });
    });
  }

  write(message) {
    if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  /** Ends it, because it must not go on. */
  end(why) {
    this.why ??= why;
    this.child.kill();
    setTimeout(() => this.isOver || this.child.kill('SIGKILL'), ENDS_MS).unref();
  }

  /** Lets it finish saving. */
  close() {
    if (this.isOver) return this.ended;
    this.child.stdin.end();
    const timers = [setTimeout(() => this.child.kill(), ENDS_MS), setTimeout(() => this.child.kill('SIGKILL'), 2 * ENDS_MS)];
    return this.ended.finally(() => timers.forEach(clearTimeout));
  }
}

/** Where a tool of Pi looks for a file. */
function place(file, cwd) {
  let full = file === '~' ? homedir() : file.startsWith('~/') ? path.join(homedir(), file.slice(2)) : file;
  try {
    if (full.startsWith('file://')) full = fileURLToPath(full);
  } catch {
    // Pi can't read it either.
  }
  return path.resolve(cwd, full);
}

/** Names that look the same, such as with another kind of space or apostrophe. */
const alike = (name) =>
  name
    .normalize('NFC')
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/\u2019/g, "'");

/** A file that has to be there. If nothing has this name, Pi takes one that looks the same, so it has to be known which. */
function existing(file, cwd) {
  const at = place(file, cwd);
  if (existsSync(at)) return at;
  try {
    const name = readdirSync(path.dirname(at)).find((n) => alike(n) === alike(path.basename(at)));
    return name && path.join(path.dirname(at), name);
  } catch {
    return undefined;
  }
}

/** Whether a file that is there is in the project. Also a link can lead out of it. */
function isInside(file, cwd) {
  const from = path.relative(realpathSync(cwd), realpathSync(file));
  return from !== '..' && !from.startsWith(`..${path.sep}`) && !path.isAbsolute(from);
}

function fileNow(file) {
  try {
    const bytes = readFileSync(file);
    return bytes.length > MAX_FILE ? undefined : bytes.toString('utf8');
  } catch {
    return null;
  }
}

/** What an edit changes, from its input. Some models give it in another form, which Pi puts right. */
function changes(tool, input, file) {
  if (tool === 'write') return [{ type: 'diff', path: file, oldText: fileNow(file) ?? null, newText: String(input.content ?? '') }];
  let { edits } = input;
  try {
    if (typeof edits === 'string') edits = JSON.parse(edits);
  } catch {
    edits = undefined;
  }
  const all = [edits ?? [], typeof input.oldText === 'string' ? input : []].flat().filter((e) => typeof e?.oldText === 'string');
  return all.map((e) => ({ type: 'diff', path: file, oldText: e.oldText, newText: String(e.newText ?? '') }));
}

const KINDS = { read: 'read', ls: 'read', grep: 'search', find: 'search', edit: 'edit', write: 'edit', bash: 'execute' };

/** Otherwise a command is taken for what the whole question is about. */
const shown = ({ command, ...rest }) => (command === undefined ? rest : { runs: command, ...rest });

/** What the names of a server's tools begin with in Pi. */
const toolPrefix = ({ name }) => `mcp__${name.replace(/\W/g, '_')}__`;

/** A call in the words of the protocol. `servers`: those that Antiphon has given to Pi. */
function described(tool, given, cwd, servers) {
  const input = isObject(given) ? given : {};
  const kind = KINDS[tool];
  const file = typeof input.path === 'string' ? (tool !== 'write' && existing(input.path, cwd)) || place(input.path, cwd) : undefined;
  if (kind === 'execute') return { name: tool, kind, title: String(input.command), rawInput: input };
  if (kind === 'edit' && file) return { name: tool, kind, title: path.basename(file), locations: [{ path: file }], content: changes(tool, input, file), rawInput: {} };
  if (kind) return { name: tool, kind, title: tool, rawInput: input, ...(file && kind === 'read' && { locations: [{ path: file }] }) };
  const server = servers.find((s) => tool.startsWith(toolPrefix(s)));
  if (server) {
    const itsTool = tool.slice(toolPrefix(server).length);
    return { name: tool, kind: 'other', title: `${server.name}: ${itsTool}`, rawInput: { ...shown(input), variant: tool }, _meta: { antiphon: { server: server.name, tool: itsTool, input } } };
  }
  if (tool === 'antiphon_subagent') return { name: tool, kind: 'think', title: String(input.description ?? 'Subagent'), rawInput: {} };
  if (tool === 'antiphon_question' || tool === 'antiphon_plan') return { name: tool, kind: 'think', title: tool === 'antiphon_plan' ? 'Plan' : 'Question', rawInput: {} };
  return { name: tool, kind: 'other', title: tool, rawInput: { ...shown(input), variant: tool } };
}

/** One conversation with Pi, or one subagent. */
class Talk {
  isRunning = false;
  /** Our extension is there, and asks before each call. */
  isGuarded = false;
  /** The calls that it has asked about. */
  questioned = new Set();
  /** What Antiphon waits for: prompts, and the summary of the conversation. */
  waits = 0;
  /** What it wants to say with the next turn. */
  unsaid = [];
  /** How many messages the model has written. */
  messages = 0;
  /** The model's last message, which says how the turn ended. */
  last;
  /** Resolved when Pi has nothing more to do. */
  settled = new Set();
  plans = false;
  toldPlans = false;
  isStopped = false;
  /** The user's last message was a slash command. */
  isCommand = false;
  subagents = new Map();
  /** What to tell a command that runs, and what became of those in the background. */
  orders = new Map();
  behind = new Map();

  constructor(bridge, { cwd, servers, args, parent, id }) {
    Object.assign(this, { bridge, cwd, servers, parent, id });
    const given = { only, isSubagent: !!parent };
    this.pi = new Pi(args, { cwd, given, heard: (m) => this.heard(m), ended: (err) => this.ended(err) });
  }

  update(update) {
    this.bridge.notify('session/update', { sessionId: this.id, update });
  }

  /** Words of the program, not of the model. Between two turns, they would look like the start of one, so they wait for the next. */
  say(text) {
    if (!this.parent && !this.isRunning && !this.waits) return void this.unsaid.push(text);
    this.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  }

  ended(err) {
    this.isRunning = false;
    for (const done of this.settled) done(err);
    this.settled.clear();
    if (!this.parent) this.bridge.lost(this, err);
  }

  // ------------------------------------------------------------ what Pi says

  heard(m) {
    switch (m.type) {
      case 'agent_start':
        this.isRunning = true;
        if (!this.isGuarded) return this.pi.end(UNASKED);
        // It was stopped before it had begun, when there was nothing to stop yet.
        if (this.isStopped && this.settled.size) void this.pi.ask('abort').catch(() => {});
        return;
      case 'message_start':
        if (m.message.role === 'assistant') this.messages++;
        return;
      case 'message_update': {
        const { type, delta } = m.assistantMessageEvent;
        const kind = { text_delta: 'agent_message_chunk', thinking_delta: 'agent_thought_chunk' }[type];
        if (kind && delta) this.update({ sessionUpdate: kind, messageId: `m${this.messages}`, content: { type: 'text', text: delta } });
        return;
      }
      case 'message_end':
        if (m.message.role === 'assistant') this.last = m.message;
        return;
      case 'tool_execution_start':
        this.update({ sessionUpdate: 'tool_call', toolCallId: m.toolCallId, status: 'in_progress', ...described(m.toolName, m.args, this.cwd, this.servers) });
        return;
      case 'tool_execution_update':
      case 'tool_execution_end': {
        const text = textOf((m.result ?? m.partialResult)?.content);
        const isOver = m.type === 'tool_execution_end';
        if (isOver && !this.questioned.delete(m.toolCallId) && !m.isError) return this.pi.end(UNASKED);
        // What an edit has changed is told already, and is shown.
        const isNews = text && !(CHANGES.has(m.toolName) && !m.isError);
        if (!isOver && !isNews) return;
        const status = !isOver ? 'in_progress' : m.isError ? 'failed' : 'completed';
        const id = m.result?.details?.antiphon?.background;
        if (id) {
          if (!this.behind.has(id)) this.behind.set(id, { state: 'running' });
          this.update({ sessionUpdate: 'tool_call_update', toolCallId: m.toolCallId, status, rawOutput: { metadata: { status: 'running', shellID: id } } });
          return;
        }
        if (isOver) this.orders.delete(m.toolCallId);
        this.update({ sessionUpdate: 'tool_call_update', toolCallId: m.toolCallId, status, ...(isNews && { content: [{ type: 'content', content: { type: 'text', text } }] }) });
        return;
      }
      case 'agent_settled':
        void this.turnEnded();
        return;
      case 'thinking_level_changed':
        void this.options().then(
          (configOptions) => this.update({ sessionUpdate: 'config_option_update', configOptions }),
          () => {},
        );
        return;
      case 'extension_error':
        this.say(`An extension of Pi has failed: ${path.basename(m.extensionPath)}: ${m.error}`);
        return;
      case 'extension_ui_request':
        void this.asked(m);
        return;
    }
  }

  async turnEnded() {
    const ended = [...this.settled];
    this.settled.clear();
    this.isRunning = false;
    await this.tellUsage();
    for (const done of ended) done();
    // An extension of the user has started it.
    if (!ended.length && !this.parent) this.bridge.notify('_antiphon/turn_ended', { sessionId: this.id, error: this.problem });
  }

  /** What went wrong in the last turn, if anything. */
  get problem() {
    return this.last?.stopReason === 'error' ? (this.last.errorMessage ?? 'the model gave no answer') : undefined;
  }

  async tellUsage() {
    if (this.parent) return;
    const { contextUsage: now } = (await this.pi.ask('get_session_stats').catch(() => undefined)) ?? {};
    if (now?.tokens) this.update({ sessionUpdate: 'usage_update', used: now.tokens, size: now.contextWindow });
  }

  // ------------------------------------------------------------ what it asks

  async asked(m) {
    const answer = (value) => this.pi.write({ type: 'extension_ui_response', id: m.id, ...(value === undefined ? { cancelled: true } : value) });
    let ours;
    try {
      const text = m.title ?? m.message;
      ours = text?.startsWith('{"antiphon":') ? JSON.parse(text) : undefined;
    } catch {
      ours = undefined;
    }
    try {
      if (!ours) return await this.askedByOthers(m, answer);
      const { antiphon: kind, ...about } = ours;
      if (kind === 'closing') return void (this.isGuarded = false);
      if (kind === 'output') return void (this.behind.get(about.id)?.state === 'running' && this.behind.set(about.id, { state: 'running', text: about.text }));
      const given =
        await this[{ call: 'mayCall', question: 'question', plan: 'plan', subagent: 'subagent', sessions: 'sessions', command: 'command', ended: 'commandEnded', ready: 'ready' }[kind]](about);
      answer({ value: JSON.stringify(given ?? null) });
    } catch {
      answer(undefined);
    }
    return undefined;
  }

  /** Our extension is loaded, maybe again. It gets the servers from here, because others can see what a program is started with. */
  ready({ session }) {
    this.isGuarded = true;
    // The user's extensions can do that, too.
    if (this.id && !this.parent && session !== this.id && !this.isCopied) {
      for (const [id, { state, text }] of this.behind) if (state === 'running') this.behind.set(id, { state: 'stopped', text });
      if (!this.isElsewhere) this.say(ANOTHER);
      this.isElsewhere = true;
    }
    return { servers: this.servers };
  }

  /** Whether a call may run, and which file it is about. */
  async mayCall({ id, tool, input, isOurs, isItsOwn }) {
    this.questioned.add(id);
    const no = (reason) => ({ allowed: false, reason });
    if (only === 'none' || (only === 'files' && !(isItsOwn && FILES.has(tool)))) return no(NOT_HERE);
    if (only === 'files') {
      // Without a path, a tool looks in all of the project.
      if (input?.path === undefined) return { allowed: true };
      const file = typeof input.path === 'string' ? existing(input.path, this.cwd) : undefined;
      return !file ? no(NO_FILE) : isInside(file, this.cwd) ? { allowed: true, path: file } : no(NOT_HERE);
    }
    if (isOurs || (isItsOwn && LOOKS.has(tool))) return { allowed: true };
    if (isItsOwn && tool === 'bash' && onlyLooks(input?.command)) return { allowed: true };
    if (this.main.plans && CHANGES.has(tool)) return no(`${PLANS} ${this.parent ? 'Only look, and report what you found.' : 'Finish your plan, and show it with antiphon_plan.'}`);
    const given = isItsOwn && CHANGES.has(tool) && typeof input?.path === 'string' ? input.path : undefined;
    const file = given === undefined ? undefined : tool === 'write' ? place(given, this.cwd) : existing(given, this.cwd);
    if (given !== undefined && !file) return no(NO_FILE);
    const about = described(tool, input, this.cwd, this.servers);
    // The tool of an extension can have the name of one of Pi's, and do something else.
    const call = isItsOwn || about._meta ? about : { ...about, kind: 'other', title: tool, content: [], rawInput: { ...shown(input ?? {}), variant: tool } };
    const { outcome } = await this.bridge.ask('session/request_permission', {
      sessionId: this.id,
      toolCall: { toolCallId: id, ...call },
      options: [
        { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
        { optionId: 'no', name: 'No', kind: 'reject_once' },
      ],
    });
    if (outcome?.optionId !== 'yes') return no(SAID_NO);
    return { allowed: true, path: file };
  }

  question({ questions }) {
    return this.bridge.ask('_antiphon/questions', { sessionId: this.id, questions });
  }

  async plan({ plan }) {
    if (!this.plans) return { text: 'Plan mode is not on, so just begin.' };
    const { outcome } = await this.bridge.ask('_antiphon/plan', { sessionId: this.id, planContent: plan });
    if (outcome !== 'approved') return { text: 'The user did not agree to start. Plan mode stays on. Ask what they want to change, and change the plan.' };
    this.plans = this.toldPlans = false;
    this.update({ sessionUpdate: 'current_mode_update', currentModeId: 'ask' });
    return { text: 'The user agreed. Plan mode is off. Begin with the work now.' };
  }

  /** Answered when there is something to tell this command: "background" or "stop". */
  command({ id }) {
    return new Promise((resolve) => this.orders.set(id, resolve));
  }

  order(id, what) {
    const give = this.orders.get(id);
    if (!give) throw fail('it has already finished');
    this.orders.delete(id);
    give(what);
  }

  commandEnded({ id, state, text }) {
    this.orders.delete(id);
    this.behind.set(id, { state, text });
    // After the user has stopped it, it waits for them.
    return { wakes: !this.isStopped };
  }

  /** The user's own extensions can ask something, too. */
  async askedByOthers(m, answer) {
    // What is only good to know is shown if the user has asked for it with a command.
    if (m.method === 'notify' && (/^(?:warning|error)$/.test(m.notifyType) || this.isCommand)) return this.say(m.message);
    const options = { select: m.options, confirm: ['Yes', 'No'], input: [], editor: [] }[m.method];
    if (!options) return undefined;
    const question = [m.title, m.message, m.prefill && `It is now:\n${m.prefill}`].filter(Boolean).join('\n\n');
    const { outcome, answers } = await this.bridge.ask('_antiphon/questions', { sessionId: this.id, questions: [{ question, options: options.map((label) => ({ label })) }] });
    const said = outcome === 'accepted' ? answers[question] : undefined;
    return answer(said === undefined ? undefined : m.method === 'confirm' ? { confirmed: said === 'Yes' } : { value: String(said) });
  }

  // -------------------------------------------------------------- subagents

  get main() {
    return this.parent ?? this;
  }

  async subagent({ description, prompt, agent, model, effort }) {
    const id = randomUUID();
    const tell = (state, more) => this.update({ sessionUpdate: 'subagent_update', sessionId: id, title: description, state: { state, ...more } });
    const own = { isStopped: false };
    this.subagents.set(id, own);
    tell('running');
    while (this.subagents.size > MOST_SUBAGENTS && ![...this.subagents.keys()].slice(0, MOST_SUBAGENTS).includes(id) && !own.isStopped) await new Promise((resolve) => setTimeout(resolve, 200));
    let problem;
    try {
      if (own.isStopped) return { report: STOPPED };
      const args = ['--no-session'];
      // A model of its own can have an effort behind it.
      if (agent?.model) args.push('--model', agent.model, ...(agent.effort ? ['--thinking', agent.effort] : []));
      else if (model) args.push('--model', model, '--thinking', agent?.effort ?? effort);
      if (agent?.instructions) args.push('--append-system-prompt', `${agent.instructions}\n`);
      // Antiphon's own tools are for the conversation with the user.
      const servers = this.servers.filter((s) => !s.name.startsWith('antiphon-'));
      if (agent?.tools.length) args.push('--tools', [...agent.tools, 'antiphon_question', ...servers.map((s) => `${toolPrefix(s)}*`)].join(','));
      const talk = (own.talk = new Talk(this.bridge, { cwd: this.cwd, servers, args, parent: this, id }));
      this.bridge.talks.set(id, talk);
      await talk.prompt([{ type: 'text', text: prompt }]);
      return { report: own.isStopped ? STOPPED : textOf(talk.last?.content) || 'It ended without a report.' };
    } catch (err) {
      if (own.isStopped) return { report: STOPPED };
      problem = err.message;
      return { error: problem };
    } finally {
      this.subagents.delete(id);
      this.bridge.talks.delete(id);
      tell('idle', own.isStopped ? { stopReason: 'cancelled' } : problem ? { stopReason: 'failed', problem } : { stopReason: 'end_turn' });
      void own.talk?.pi.close();
    }
  }

  // ------------------------------------------------------ what Antiphon asks

  /** What the user can choose. */
  async options() {
    const [state, { models }, { levels }] = await Promise.all(['get_state', 'get_available_models', 'get_available_thinking_levels'].map((t) => this.pi.ask(t)));
    const { model } = state;
    const isKnown = model && model.provider !== 'unknown';
    const several = new Set(models.map((m) => m.provider)).size > 1;
    const all = models.map((m) => ({ value: `${m.provider}/${m.id}`, name: m.name || m.id, ...(several && { description: m.provider }) }));
    const now = isKnown && `${model.provider}/${model.id}`;
    if (now && !all.some((m) => m.value === now)) all.unshift({ value: now, name: model.name || model.id });
    return [
      ...(isKnown ? [{ id: 'model', name: 'Model', type: 'select', currentValue: now, options: all }] : []),
      { id: 'reasoning_effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: state.thinkingLevel, options: levels.map((value) => ({ value, name: value })) },
    ];
  }

  async commands() {
    const { commands } = await this.pi.ask('get_commands');
    const all = commands.filter((c) => !c.name.startsWith('antiphon-')).map((c) => ({ name: c.name, description: c.description ?? '' }));
    this.update({
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'compact', description: 'Summarize the conversation to free up context', input: { hint: 'what to keep' } }, ...all],
    });
  }

  async prompt(parts) {
    this.waits++;
    for (const text of this.unsaid.splice(0)) this.say(text);
    try {
      return await this.answered(parts);
    } finally {
      this.waits--;
    }
  }

  async answered(parts) {
    const words = parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n\n');
    // Only what the user types may be a command of Pi: these run without a question. What another agent asks for is a task.
    const text = this.parent || only ? `Your task:\n\n${words}` : words;
    const [, compact, keep] = /^\/(compact)(?:\s+([^]*))?$/.exec(text.trim()) ?? [];
    this.isStopped = false;
    if (compact) {
      try {
        await this.pi.ask('compact', keep && { customInstructions: keep });
      } catch (err) {
        if (this.isStopped) return { stopReason: 'cancelled' };
        throw err;
      }
      await this.tellUsage();
      return { stopReason: 'end_turn' };
    }
    this.isCommand = text.startsWith('/');
    const note = this.isCommand || this.plans === this.toldPlans ? undefined : PLAN_NOTE[this.plans ? 'on' : 'off'];
    if (note) this.toldPlans = this.plans;
    const images = parts.flatMap((p) => (p.type === 'image' ? [{ type: 'image', data: p.data, mimeType: p.mimeType }] : []));
    let done;
    const over = new Promise((resolve, reject) => (done = (err) => (err ? reject(err) : resolve())));
    over.catch(() => {});
    this.last = undefined;
    const message = [text, note].filter(Boolean).join('\n\n');
    await this.pi.ask('prompt', { message, ...(images.length && { images }), streamingBehavior: 'steer' }, ({ disposition }) => {
      // A command of an extension is done at once, unless it has started a turn.
      if (disposition !== 'handled' || this.isRunning) this.settled.add(done);
      else done();
    });
    await over;
    if (this.isStopped || this.last?.stopReason === 'aborted') return { stopReason: 'cancelled' };
    if (this.problem) throw fail(this.problem);
    return { stopReason: this.last?.stopReason === 'length' ? 'max_tokens' : 'end_turn' };
  }

  async steer(parts) {
    if (!this.isRunning) return { outcome: 'promptRequired' };
    // It starts a turn if the last one has just ended.
    await this.pi.ask('prompt', { message: textOf(parts), streamingBehavior: 'steer' });
    return { outcome: 'steered' };
  }

  async stop() {
    if (!this.parent && !this.isRunning && !this.waits) return;
    this.isStopped = true;
    for (const own of this.subagents.values()) {
      own.isStopped = true;
      void own.talk?.stop();
    }
    const own = this.parent?.subagents.get(this.id);
    if (own) own.isStopped = true;
    // What waits would be said after all.
    await Promise.all(['clear_queue', 'abort'].map((what) => this.pi.ask(what).catch(() => {})));
    // Nothing else can go on in it.
    if (this.parent) void this.pi.close();
  }

  /** Tells again what was said. */
  async tellAgain() {
    const { entries, leafId } = await this.pi.ask('get_entries');
    const byId = new Map(entries.map((e) => [e.id, e]));
    const branch = [];
    for (let e = byId.get(leafId); e; e = byId.get(e.parentId)) branch.unshift(e);
    for (const { id, type, message } of branch) {
      if (type !== 'message') continue;
      const say = (sessionUpdate, text) => text && this.update({ sessionUpdate, messageId: id, content: { type: 'text', text } });
      if (message.role === 'user') say('user_message_chunk', textOf(message.content));
      if (message.role !== 'assistant') continue;
      for (const c of message.content) {
        if (c.type === 'text') say('agent_message_chunk', c.text);
        if (c.type === 'toolCall') this.update({ sessionUpdate: 'tool_call', toolCallId: c.id, status: 'completed', kind: 'other', title: c.name });
      }
    }
  }
}

/** The other end: what Antiphon asks, and what it is asked. */
class Bridge {
  talks = new Map();
  waiting = new Map();
  count = 0;
  /** The conversation that was opened last. Without it, there is nothing to go on for. */
  main;

  constructor() {
    lines(process.stdin, (m) => void this.heard(m));
    process.stdin.on('end', () => void this.end());
  }

  send(message) {
    // For whoever reads it, these two can also end a line.
    const text = JSON.stringify({ jsonrpc: '2.0', ...message }).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
    process.stdout.write(`${text}\n`);
  }
  notify(method, params) {
    this.send({ method, params });
  }
  ask(method, params) {
    const id = ++this.count;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  async heard({ id, method, params = {}, result, error }) {
    if (!method) {
      const w = this.waiting.get(id);
      this.waiting.delete(id);
      if (error) w?.reject(fail(error.message));
      else w?.resolve(result);
      return;
    }
    try {
      if (!Object.hasOwn(METHODS, method)) throw fail(`${method} is not supported`, UNKNOWN);
      const answer = await METHODS[method](this, params);
      if (id !== undefined) this.send({ id, result: answer === undefined ? {} : answer });
    } catch (err) {
      if (id !== undefined) this.send({ id, error: { code: err.code ?? -32603, message: err.message } });
    }
  }

  talk(id) {
    const talk = this.talks.get(id);
    if (!talk) throw fail('there is no such conversation');
    return talk;
  }

  async open({ cwd, mcpServers = [] }, args) {
    const talk = new Talk(this, { cwd, servers: mcpServers, args: [...args, ...RESTRICTED[only]] });
    const { sessionId } = await talk.pi.ask('get_state');
    talk.id = sessionId;
    this.talks.set(sessionId, talk);
    return talk;
  }

  /** A conversation can't go on without its program. */
  lost(talk, err) {
    if (this.main !== talk || this.isEnding) return;
    process.stderr.write(`${err.message}\n`);
    void this.end();
  }

  async end() {
    this.isEnding = true;
    await Promise.all([...this.talks.values()].map((t) => t.pi.close()));
    process.exit(0);
  }
}

/** Also the tools of servers and extensions are refused, in `mayCall`. */
const RESTRICTED = { none: ['--no-tools', '--no-mcp'], files: ['--tools', [...FILES].join(','), '--no-mcp'], helper: [], undefined: [] };

const METHODS = {
  initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } }),

  async 'session/new'(bridge, params) {
    const talk = await bridge.open(params, []);
    const configOptions = await talk.options();
    if (!configOptions.some((o) => o.id === 'model')) {
      bridge.talks.delete(talk.id);
      await talk.pi.close();
      throw fail('Pi has no model that it can use', AUTH_REQUIRED);
    }
    bridge.main = talk;
    void talk.commands().catch(() => {});
    return { sessionId: talk.id, configOptions };
  },

  async 'session/load'(bridge, params) {
    const talk = await bridge.open(params, ['--session', params.sessionId]);
    bridge.main = talk;
    await talk.tellAgain();
    void talk.commands().catch(() => {});
    void talk.tellUsage();
    return { configOptions: await talk.options() };
  },

  async 'session/list'(bridge, { cwd }) {
    const talk = new Talk(bridge, { cwd: cwd ?? process.cwd(), servers: [], args: ['--no-mcp'] });
    try {
      return await new Promise((resolve, reject) => {
        talk.sessions = ({ sessions }) => resolve({ sessions: sessions.map((s) => ({ sessionId: s.id, cwd: s.cwd, title: s.title, updatedAt: s.modified })) });
        talk.pi.ask('prompt', { message: `/antiphon-sessions ${cwd ? '' : 'all'}` }).catch(reject);
      });
    } finally {
      void talk.pi.close();
    }
  },

  /** Ends at a message of the user, without it. The program is in the copy after that, so nothing else can be done with it. */
  async '_antiphon/copy'(bridge, { sessionId, before }) {
    const talk = bridge.talk(sessionId);
    const { pi } = talk;
    talk.isCopied = true;
    const { cancelled } = await (before ? pi.ask('fork', { entryId: before }) : pi.ask('clone'));
    if (cancelled) throw fail('an extension of Pi does not allow a copy');
    return { sessionId: (await pi.ask('get_state')).sessionId };
  },

  async 'session/close'(bridge, { sessionId }) {
    const talk = bridge.talk(sessionId);
    bridge.talks.delete(sessionId);
    if (bridge.main === talk) bridge.main = undefined;
    await talk.pi.close();
  },

  async 'session/set_config_option'(bridge, { sessionId, configId, value }) {
    const talk = bridge.talk(sessionId);
    const [provider, ...model] = value.split('/');
    if (configId === 'model') await talk.pi.ask('set_model', { provider, modelId: model.join('/') });
    else await talk.pi.ask('set_thinking_level', { level: value });
    return { configOptions: await talk.options() };
  },

  'session/set_mode'(bridge, { sessionId, modeId }) {
    bridge.talk(sessionId).plans = modeId === 'plan';
  },

  'session/prompt': (bridge, { sessionId, prompt }) => bridge.talk(sessionId).prompt(prompt),
  '_antiphon/background': (bridge, { sessionId, id }) => bridge.talk(sessionId).order(id, 'background'),
  '_antiphon/stop': (bridge, { sessionId, id }) => bridge.talk(sessionId).order(id, 'stop'),
  /** What became of a command in the background. */
  '_antiphon/command': (bridge, { sessionId, id }) => bridge.talk(sessionId).behind.get(id) ?? null,
  '_antiphon/steer': (bridge, { sessionId, prompt }) => bridge.talk(sessionId).steer(prompt),
  'session/cancel'(bridge, { sessionId }) {
    // A subagent may still wait for its turn.
    const waiting = [...bridge.talks.values()].map((t) => t.subagents.get(sessionId)).find(Boolean);
    if (waiting) waiting.isStopped = true;
    return bridge.talks.get(sessionId)?.stop();
  },
};

new Bridge();
