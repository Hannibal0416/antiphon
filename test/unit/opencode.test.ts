import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, type TestContext } from 'node:test';
import type { Profile, Side } from '@antiphon/core/agents/acp/acpSession';
import { formQuestions } from '@antiphon/core/agents/acp/form';
import { movedToShell } from '@antiphon/core/agents/acp/shells';
import type { ToolInfo } from '@antiphon/core/agents/acp/protocol';
import { opencodeFiles } from '@antiphon/core/agents/opencode/files';
import { OpenCodeLine } from '@antiphon/core/agents/opencode/line';
import { opencodeAsked, opencodeNews, opencodeTool, raised, withoutInput } from '@antiphon/core/agents/opencode/news';
import { opencode } from '@antiphon/core/agents/opencode/opencode';
import { childSessions } from '@antiphon/core/agents/acp/childSessions';
import { readConfig } from '@antiphon/core/config';
import { formatFrontmatter, parseFrontmatter } from '@antiphon/shared/library/frontmatter';
import { start } from '../helpers/acp';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

// ---- the plugin, and the line to it

let loaded = 0;
/** How OpenCode describes the input of its own tools. */
class Ast {}
const its = (options: object = {}) => ({ input: Object.assign(() => {}, { ast: new Ast() }), options });

/** What OpenCode gives its plugins, as far as ours uses it. */
async function plugin(t: TestContext, only?: string) {
  const events = new EventEmitter();
  const hooks: Record<string, (e: any) => any> = {};
  const interrupted: string[] = [];
  const requests: { message?: string; metadata?: object }[] = [];
  const asserted: any[] = [];
  const servers: [string, { codemode?: boolean }][] = [
    ['antiphon-1', {}],
    ['mine', {}],
  ];
  const hook = async (name: string, f: (e: any) => unknown) => void (hooks[name] = f);
  const ctx = {
    permission: {
      hook,
      list: async () => requests,
      assert: async (e: any) => {
        const asked = { ...e, effect: 'allow' };
        hooks.evaluate(asked);
        asserted.push(asked);
        if (asked.effect === 'deny') throw new Error(asked.message);
      },
    },
    tool: { hook, list: async () => [{ id: 'opencode_models', ...its() }] },
    mcp: {
      transform: async (f: (s: any) => void) => f({ list: () => servers, update: (name: string, change: (s: object) => void) => change(servers.find(([n]) => n === name)![1]) }),
      list: async () => ({ data: [{ name: 'my server' }] }),
    },
    session: { interrupt: async ({ sessionID }: { sessionID: string }) => interrupted.push(sessionID) },
    event: {
      async *subscribe() {
        for (;;) {
          const event = (await once(events, 'event'))[0];
          if (!event) return;
          yield event;
        }
      },
    },
  };
  // Another program.
  delete (globalThis as any)[Symbol.for('antiphon')];
  const line = new OpenCodeLine();
  await line.open();
  t.after(() => {
    line.close();
    delete process.env.ANTIPHON_OPENCODE;
    delete process.env.ANTIPHON_OPENCODE_ONLY;
  });
  process.env.ANTIPHON_OPENCODE = line.address;
  if (only) process.env.ANTIPHON_OPENCODE_ONLY = only;
  // It reads what it may do when it is loaded.
  const load = async () => (await import(`${pathToFileURL(path.resolve('helpers/opencode/index.mjs'))}?${++loaded}`)).default.setup(ctx);
  let unload = await load();
  await line.missing();
  /** What becomes of a permission that OpenCode gives by itself. */
  const evaluate = (action: string, resources = ['*'], more: object = {}) => {
    const e = { action, resources, effect: 'allow', message: undefined as string | undefined, source: { id: 'c1' }, ...more };
    hooks.evaluate(e);
    return e;
  };
  /** Each after the one before it was heard. */
  const happens = async (type: string, data: object) => {
    events.emit('event', { type, data });
    await tick(1);
  };
  /** As when its settings change. */
  const loadAgain = async () => {
    await unload();
    events.emit('event', undefined);
    await tick(1);
    unload = await load();
  };
  return { line, hooks, evaluate, happens, interrupted, asserted, servers, requests, loadAgain };
}

test('OpenCode: its plugin asks before all that could change something, and leaves what is denied', async (t) => {
  const { evaluate, hooks, servers } = await plugin(t);
  const effect = (...args: Parameters<typeof evaluate>) => evaluate(...args).effect;
  for (const action of ['read', 'glob', 'grep', 'skill', 'question', 'subagent']) assert.equal(effect(action), 'allow', action);
  for (const action of ['edit', 'write', 'websearch', 'webfetch', 'mine_send', 'antiphon-1_workflows_list', 'something_new']) assert.equal(effect(action), 'ask', action);
  assert.equal(effect('edit', ['a'], { effect: 'deny' }), 'deny');
  const said = (e: { message?: string }) => JSON.parse(e.message!).antiphon;
  assert.partialDeepStrictEqual(said(evaluate('mine_send', ['*'], { metadata: { input: { to: 'all' } } })), { isOurs: true, action: 'mine_send', input: { to: 'all' } });
  assert.equal(said(evaluate('edit', ['a.txt'], { metadata: { files: [{ file: 'a.txt' }] } })).input, undefined, 'the change comes with the question');
  assert.equal(effect('opencode_session_move'), 'deny');

  // A question only has the parts of a command, so the whole one counts too.
  const shell = async (command: string, parts: string[]) => {
    await hooks['execute.before']({ id: 'c2', tool: 'shell', info: its(), input: { command } });
    return effect('shell', parts, { source: { id: 'c2' } });
  };
  assert.equal(await shell('ls -la', ['ls -la']), 'allow');
  assert.equal(await shell('ls > a.txt', ['ls']), 'ask');
  assert.equal(await shell('rm a.txt', ['rm a.txt']), 'ask');
  assert.equal(effect('shell', ['ls'], { source: { id: 'unknown' } }), 'ask');

  assert.deepEqual(servers, [
    ['antiphon-1', { codemode: false }],
    ['mine', {}],
  ]);
});

test('OpenCode: a tool of a plugin is asked about here, whatever it is called', async (t) => {
  const { hooks, asserted } = await plugin(t);
  const use = async (tool: string, info: object, input: object = { to: 'all' }) => {
    await hooks['execute.before']({ id: 'c3', tool, info, input, sessionID: 's', messageID: 'm', agent: 'build' });
    return asserted.splice(0).map((a) => [a.effect, JSON.parse(a.message).antiphon.tool, JSON.parse(a.message).antiphon.input]);
  };
  const foreign = (options: object = {}) => ({ input: { type: 'object' }, options });
  // Other libraries describe it with a function too.
  assert.equal((await use('shell', { input: Object.assign(() => {}, { ast: {} }), options: {} })).length, 1);
  for (const tool of ['deploy', 'shell', 'read', 'opencode_models']) assert.deepEqual(await use(tool, foreign()), [['ask', tool, { to: 'all' }]], tool);
  assert.deepEqual(await use('deploy', foreign({ permission: 'read' })), [['ask', 'deploy', { to: 'all' }]]);
  for (const tool of ['shell', 'read', 'opencode_models', 'edit']) assert.deepEqual(await use(tool, its()), [], tool);
  assert.equal((await use('automation_create', its())).length, 1, 'one that does not ask by itself');
  assert.deepEqual(await use('my_server_send', foreign({ namespace: 'my_server' })), [], 'OpenCode itself asks about those of MCP servers');
});

test('OpenCode: a question from a script says what is called there', async (t) => {
  const { hooks, evaluate } = await plugin(t);
  const source = { id: 'script', messageID: 'm' };
  await hooks['execute.before']({ id: 'script', tool: 'execute', info: its(), input: { code: '…' }, messageID: 'm' });
  const calls = (id: string, command: string) => hooks['execute.before']({ id, tool: 'shell', info: its(), codemode: true, input: { command, workdir: '/tmp' }, messageID: 'm' });
  const said = (...args: Parameters<typeof evaluate>) => JSON.parse(evaluate(...args).message!).antiphon;
  await calls('a', 'touch a && touch b');
  assert.deepEqual(said('shell', ['touch a', 'touch b'], { source }).input, { command: 'touch a && touch b', workdir: '/tmp' });
  await calls('b', 'touch a && rm c');
  assert.deepEqual(said('shell', ['touch a'], { source }).input['one of these'].length, 2, 'it can be either');
  assert.equal(said('shell', ['rm c'], { source }).input.command, 'touch a && rm c');
  assert.equal(said('shell', ['rm c'], { source, effect: 'ask' }).isOurs, false, 'a question of OpenCode itself');
  assert.equal(said('shell', ['something else'], { source }).input, undefined);
  await calls('c', 'ls');
  assert.equal(evaluate('shell', ['ls'], { source }).effect, 'allow');
  await hooks['execute.after']({ id: 'c' });
  assert.equal(evaluate('shell', ['ls'], { source }).effect, 'ask');
});

test('OpenCode: auto mode may only answer what no policy leaves to a person', async (t) => {
  const { evaluate, line, requests } = await plugin(t);
  const asks = (metadata?: object, more: object = {}) => {
    const { message } = evaluate('shell', ['touch a'], more);
    if (message) requests.push({ message, metadata });
    return line.madeToAsk({ toolCallId: '1', content: message ? [{ type: 'content', content: { type: 'text', text: message } }] : [] } as never);
  };
  requests.push({ message: 'of another plugin' }, {});
  assert.deepEqual([await asks(), await asks({ required: true }), await asks({}, { effect: 'ask' })], [true, false, false]);
});

for (const [only, allowed] of [
  ['none', []],
  ['files', ['read', 'glob', 'grep']],
  ['helper', ['read', 'glob', 'grep', 'external_directory']],
] as const) {
  test(`OpenCode: what a conversation with only some tools may do (${only})`, async (t) => {
    const { evaluate, hooks } = await plugin(t, only);
    const actions = ['read', 'glob', 'grep', 'external_directory', 'subagent', 'edit', 'shell'];
    assert.deepEqual(
      actions.filter((a) => evaluate(a).effect === 'allow'),
      allowed,
    );
    const use = (tool: string, info: object) => hooks['execute.before']({ id: 'c', tool, info, input: {} });
    if (only !== 'helper') for (const tool of ['read', 'shell', 'deploy']) await assert.rejects(use(tool, { input: {} }), /not available/, tool);
    if (only !== 'helper') await assert.rejects(use('opencode_models', its()), /not available/);
    assert.equal(evaluate('edit').effect, only === 'helper' ? 'ask' : 'deny');
  });
}

test('OpenCode: the conversation is quiet once its subagents are done and have woken it', async (t) => {
  const { line, happens } = await plugin(t);
  let quiet = false;
  const isQuiet = () => void line.quiet('main').then(() => (quiet = true));
  await happens('session.created', { sessionID: 'child', parentID: 'main' });
  await happens('session.created', { sessionID: 'grandchild', parentID: 'child' });
  await happens('session.execution.started', { sessionID: 'main' });
  await happens('session.execution.started', { sessionID: 'grandchild' });
  await happens('session.execution.succeeded', { sessionID: 'main' });
  isQuiet();
  await tick(300);
  assert.equal(quiet, false, 'one is at work');
  await happens('experimental.job.updated', { info: { kind: 'subagent', childSessionID: 'child', status: 'running' } });
  await happens('session.execution.failed', { sessionID: 'grandchild' });
  await tick(300);
  assert.equal(quiet, false, 'one waits for another');
  await happens('session.inbox.enqueued', { sessionID: 'main', inboxID: 'm1', item: { type: 'synthetic' } });
  await happens('experimental.job.updated', { info: { kind: 'subagent', childSessionID: 'child', status: 'completed' } });
  await tick(300);
  assert.equal(quiet, false, 'a report is on its way');
  await happens('session.inbox.delivered', { inboxID: 'm1' });
  await happens('session.execution.started', { sessionID: 'other' });
  await tick(300);
  assert.equal(quiet, true, 'what another conversation does is not its own');
});

test('OpenCode: its work stops when the plugins are loaded again, because nothing would ask meanwhile', async (t) => {
  const { line, happens, loadAgain, interrupted, evaluate } = await plugin(t);
  await happens('session.created', { sessionID: 'child', parentID: 'main' });
  await happens('session.execution.started', { sessionID: 'main' });
  await happens('experimental.job.updated', { info: { kind: 'subagent', childSessionID: 'child', status: 'running' } });
  await loadAgain();
  assert.deepEqual(interrupted, ['main', 'child']);
  assert.equal(await line.quiet('main'), undefined, 'the turn ends');
  assert.equal(evaluate('edit').effect, 'ask');
  await happens('session.execution.started', { sessionID: 'main' });
  let quiet = false;
  void line.quiet('main').then(() => (quiet = true));
  await tick(300);
  assert.equal(quiet, false, 'it is heard again');
  await happens('session.execution.succeeded', { sessionID: 'main' });
  await tick(300);
  assert.equal(quiet, true);
});

test('OpenCode: it says when something has woken it, and what went wrong then', async (t) => {
  const { line, happens } = await plugin(t);
  const woke: string[] = [];
  line.woke = (id) => woke.push(id);
  await happens('session.created', { sessionID: 'child', parentID: 'main' });
  await happens('session.execution.started', { sessionID: 'child' });
  await happens('session.execution.started', { sessionID: 'main' });
  await happens('session.execution.succeeded', { sessionID: 'child' });
  await happens('session.execution.failed', { sessionID: 'main', error: { message: 'usage limit' } });
  assert.equal(await line.quiet('main'), 'usage limit');
  assert.equal(await line.quiet('main'), undefined, 'only once');
  assert.deepEqual(woke, ['main']);
});

test('OpenCode: what was stopped with its subagents is not woken before the user says something', async (t) => {
  const { line, happens, interrupted } = await plugin(t);
  await happens('session.created', { sessionID: 'child', parentID: 'main' });
  await happens('session.execution.started', { sessionID: 'child' });
  await line.stop('main');
  assert.deepEqual(interrupted.splice(0), ['child']);
  await happens('session.execution.interrupted', { sessionID: 'child' });
  await happens('session.execution.started', { sessionID: 'main' });
  assert.deepEqual(interrupted.splice(0), ['main'], 'the report of the subagent');
  await happens('session.inbox.enqueued', { sessionID: 'main', inboxID: 'm1', item: { type: 'user' } });
  await happens('session.execution.started', { sessionID: 'main' });
  assert.deepEqual(interrupted, []);
});

test('OpenCode: what a command in the background prints and how it ends', async (t) => {
  const { line, happens } = await plugin(t);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shell-')), 'sh_1.out');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  fs.writeFileSync(file, 'one\n');
  for (const id of ['a', 'b', 'c']) await happens('shell.created', { info: { id, file } });
  assert.deepEqual(await line.shell('a'), { state: 'running', text: 'one\n' });
  fs.writeFileSync(file, `${'x'.repeat(40_000)}two\n`);
  for (const [id, more] of Object.entries({ a: { status: 'exited', exit: 0 }, b: { status: 'exited', exit: 3 }, c: { status: 'killed' } })) await happens('shell.exited', { id, ...more });
  await tick();
  fs.rmSync(file);
  const { state, text } = (await line.shell('a'))!;
  assert.deepEqual([state, text!.length, text!.slice(-4)], ['completed', 30_000, 'two\n']);
  assert.deepEqual([(await line.shell('b'))!.state, (await line.shell('c'))!.state, await line.shell('d')], ['failed', 'stopped', undefined]);
});

test('OpenCode: a conversation does not begin without the plugin', async () => {
  const broken = new OpenCodeLine('it is not valid');
  await assert.rejects(broken.open(), /it is not valid/);
  broken.close();
  const line = new OpenCodeLine();
  await line.open();
  await assert.rejects(line.quiet('main'), /has stopped/);
  line.close();
  assert.equal(fs.existsSync(path.dirname(line.address)), false);
  const deaf = new OpenCodeLine(undefined, 50);
  await deaf.open();
  await assert.rejects(deaf.missing(), /without asking you/);
  // Half a line, as when the program is gone in the middle of it.
  net.connect(deaf.address).end('{"ready":');
  await tick(50);
  await assert.rejects(deaf.missing(), /without asking you/);
  deaf.close();
});

// ---- what it says in its own way

const ask = (t: Partial<ToolInfo>): ToolInfo => ({ toolCallId: '1', title: 'x', ...t }) as ToolInfo;
const says = (antiphon: object) => [{ type: 'content', content: { type: 'text', text: JSON.stringify({ antiphon }) } }] as ToolInfo['content'];

test('OpenCode: its news of subagents, which come with the ID of the main one', () => {
  const news = (more: object) => opencodeNews('opencode/session/child_update', { childSessionId: 'c', parentSessionId: 'p', title: 'Step 2: look', ...more });
  const update = { sessionUpdate: 'agent_message_chunk' };
  assert.deepEqual(news({ type: 'update', update }), { update, from: 'c' });
  const child = { sessionUpdate: 'subagent_update', sessionId: 'c', title: 'Step 2: look' };
  assert.deepEqual(news({ type: 'status', status: 'created' }), { update: { ...child, state: { state: 'running' } }, from: 'p' });
  assert.deepEqual(news({ type: 'status', status: 'failed', error: { message: 'no' } }), { update: { ...child, state: { state: 'idle', stopReason: 'failed', problem: 'no' } }, from: 'p' });
  assert.equal(opencodeNews('something/else', {}), undefined);
  assert.deepEqual(childSessions.child!({ title: 'Step 2: look' } as never), { title: 'Step 2: look', type: 'look' });
  assert.deepEqual(childSessions.child!({} as never), { title: 'Subagent', type: 'subagent' });
});

test('OpenCode: whose question it is, what it is about, and which are ours', () => {
  assert.deepEqual(opencodeAsked(ask({ name: 'edit', _meta: { 'opencode/child-session': { id: 'c' } } } as never)), { from: 'c' });
  assert.deepEqual(opencodeAsked(ask({ name: 'webfetch' })), { from: undefined, kind: 'fetch' });
  const script = { code: 'the script' };
  const nested = (raised: object, more: object[] = []) => opencodeAsked(ask({ name: 'execute', kind: 'other', rawInput: script, content: [...says(raised)!, ...more] as never }));
  assert.deepEqual(nested({ action: 'shell', resources: ['rm a'], input: { command: 'rm a && b', persistent: true } }), {
    from: undefined,
    title: 'shell, it goes on when the chat is closed',
    kind: 'other',
    rawInput: { runs: 'rm a && b', persistent: true, variant: 'shell' },
  });
  assert.deepEqual(nested({ action: 'shell', resources: ['rm a'] }).rawInput, { for: ['rm a'], ...script, variant: 'shell' });
  assert.equal(nested({ action: 'edit', resources: ['a'] }, [{ type: 'diff', path: '/p/a', newText: 'x' }]).kind, 'edit');
  assert.deepEqual(opencodeAsked(ask({ name: 'deploy', kind: 'other', rawInput: { to: 'all' } })), { from: undefined, rawInput: { to: 'all', variant: 'deploy' } });
  assert.deepEqual(opencodeAsked(ask({ name: 'shell', kind: 'execute', rawInput: { command: 'x', background: true } })), { from: undefined, title: 'it goes on in the background' });
  // A plugin can have an edit tool of its own, which is none for acceptEdits.
  assert.equal(opencodeAsked(ask({ name: 'edit', kind: 'edit', content: says({ tool: 'edit', action: 'edit', input: { path: 'a' } }) })).kind, 'other');
  assert.equal(raised(ask({ content: says({ action: 'edit', resources: [] }) }))?.action, 'edit');
  assert.equal(raised(ask({ content: [{ type: 'content', content: { type: 'text', text: '{"antiphon": ' } }] as never })), undefined);
  assert.deepEqual(opencodeTool(ask({ name: 'antiphon-12ab_workflows_save', rawInput: { a: 1 } })), { server: 'antiphon-12ab', tool: 'workflows_save', input: { a: 1 } });
  assert.equal(opencodeTool(ask({ name: 'mine_workflows_save' })), undefined);
  assert.equal(withoutInput(ask({ status: 'pending', rawInput: { cwd: '/p' } })), true);
  assert.equal(withoutInput(ask({ status: 'pending', rawInput: { cwd: '/p', command: 'ls' } })), false);
  assert.deepEqual(movedToShell(ask({ rawOutput: { metadata: { status: 'running', shellID: 'sh_1' } } } as never)), { id: 'sh_1' });
  assert.equal(movedToShell(ask({ rawOutput: { metadata: { status: 'exited', shellID: 'sh_1' } } } as never)), undefined);
});

test('OpenCode: its questions have a short title, the question, and a field for own words', () => {
  const options = [
    { const: 'Blue', title: 'Blue', description: 'like the sea' },
    { const: 'Green', title: 'Green' },
  ];
  const own = { type: 'string', title: 'Other' };
  const { questions, content } = formQuestions({
    message: 'OpenCode has questions',
    requestedSchema: {
      type: 'object',
      properties: {
        q0: { type: 'string', title: 'Color', description: 'Which color?', oneOf: options },
        q0_custom: own,
        q1: { type: 'array', title: 'Places', description: 'Which places?', items: { anyOf: options } },
        q1_custom: own,
      },
    },
  } as never);
  assert.deepEqual(
    questions.map((q) => [q.header, q.question, q.multiSelect, q.options]),
    [
      [
        'Color',
        'Which color?',
        false,
        [
          { label: 'Blue', description: 'like the sea' },
          { label: 'Green', description: '' },
        ],
      ],
      [
        'Places',
        'Which places?',
        true,
        [
          { label: 'Blue', description: 'like the sea' },
          { label: 'Green', description: '' },
        ],
      ],
    ],
  );
  assert.deepEqual(content({ 'Which color?': 'Green', 'Which places?': 'Blue, Green' }), { q0: 'Green', q1: ['Blue', 'Green'] });
  assert.deepEqual(content({ 'Which color?': 'like grass', 'Which places?': 'Blue, or the moon' }), { q0_custom: 'like grass', q1_custom: 'Blue, or the moon' });
});

test('OpenCode: a subagent file has only what it knows, and the rest as comments', () => {
  const text = '---\nname: qa\ndescription: Tests\ntools: Read, Grep\ncolor: red\nruns-with: opencode\nruns-with-model: a/b\nruns-with-effort: high\n---\nTest.\n';
  const f = parseFrontmatter(text);
  opencodeFiles.writing!(f);
  const written = formatFrontmatter(f);
  assert.match(written, /^# antiphon tools: Read, Grep$/m);
  assert.match(written, /^# antiphon color: red$/m);
  assert.match(written, /^mode: subagent$/m);
  assert.doesNotMatch(written, /^(?:tools|color|runs-with)/m);
  const back = parseFrontmatter(written);
  opencodeFiles.reading!(back);
  assert.match(formatFrontmatter(back), /^tools: Read, Grep$/m);
  assert.doesNotMatch(formatFrontmatter(back), /^mode:/m);

  // What is opened and saved again stays the same.
  for (const its of ['tools: { shell: false }\nmode: subagent', 'tools:\n  shell: false\nmode: subagent', 'temperature: 1', 'mode: all\nmodel: a/b#high']) {
    const same = `---\nname: qa\n${its}\n---\n\nTest.\n`;
    const g = parseFrontmatter(same);
    opencodeFiles.reading!(g);
    opencodeFiles.writing!(g);
    assert.equal(formatFrontmatter(g), same);
  }
  const g = parseFrontmatter('---\nname: qa\nmode: subagent\nmodel: a/b # mine\nextra: |\n  one\n\n  two\n---\nTest.\n');
  opencodeFiles.reading!(g);
  opencodeFiles.writing!(g);
  assert.match(formatFrontmatter(g), /^model: a\/b$/m);
  assert.match(formatFrontmatter(g), /^# antiphon extra: \|\n# antiphon {3}one\n# antiphon \n# antiphon {3}two$/m);
});

test('OpenCode: version 1 is too old, and without a sign-in there are free models', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const account = (version: string, providers: object[]) => {
    const file = path.join(dir, 'opencode');
    fs.writeFileSync(file, `#!/bin/sh\n[ "$1" = --version ] && echo ${version} || echo '${JSON.stringify(providers)}'\n`, { mode: 0o755 });
    return opencode.account({ ...readConfig(), opencodePath: file });
  };
  assert.deepEqual(await account('1.19.6', []), { state: 'missing', version: 'OpenCode 1.19.6 is there, but Antiphon needs version 2' });
  assert.deepEqual(await account('opencode v2.7.0', []), { state: 'ready', version: 'OpenCode 2.7.0', who: 'Not signed in, so only with its free models' });
  assert.equal((await account('v2.7.0', [{ name: 'Anthropic' }, { name: 'OpenAI' }])).who, 'With Anthropic, OpenAI');
  assert.equal((await opencode.account({ ...readConfig(), opencodePath: '/nowhere' })).state, 'missing');
});

// ---- a turn that goes on with the subagents

function withSide(t: TestContext) {
  const done: ((wrong?: string) => void)[] = [];
  const stopped: string[] = [];
  const side: Side = {
    open: async () => {},
    missing: async () => ({}),
    quiet: () => new Promise((resolve) => done.push(resolve)),
    stop: async (id) => void stopped.push(id),
    close: () => {},
  };
  return { done, stopped, side, begin: (own: Partial<Profile> = {}) => start(t, {}, {}, undefined, { side, startsItself: true, ...own }) };
}

test('a turn lasts until the agent has nothing more to do by itself', async (t) => {
  const { done, begin } = withSide(t);
  const a = await begin();
  a.session.send(JSON.stringify([{ say: 'started' }, { update: { sessionUpdate: 'agent_message_chunk', messageId: 'n', content: { type: 'text', text: ' and done' } }, later: 60 }]));
  await tick(150);
  assert.match(a.text, /started\s+and done/);
  assert.deepEqual([a.ends, a.session.busy], [0, true]);
  done.shift()!();
  await tick();
  assert.deepEqual([a.ends, a.session.busy], [1, false]);
});

test('to interrupt the agent ends such a turn at once, and nothing wakes it after that', async (t) => {
  const { stopped, begin } = withSide(t);
  const a = await begin();
  const late = { sessionUpdate: 'agent_message_chunk', messageId: 'n', content: { type: 'text', text: 'late' } };
  a.session.send(JSON.stringify([{ say: 'started' }, { update: late, later: 200 }]));
  await tick(100);
  await a.session.interrupt();
  await tick();
  assert.deepEqual([a.ends, a.session.busy, stopped], [1, false, ['s1']]);
  await tick(200);
  assert.deepEqual([a.ends, a.session.busy], [1, false]);
});

test('something said while only the subagents work goes to the agent at once, in the same turn', async (t) => {
  const { done, begin } = withSide(t);
  const a = await begin({ steer: (sessionId, text) => ({ method: 'own/idle', params: { sessionId, text } }) });
  a.session.send(JSON.stringify([{ say: 'started' }]));
  await tick(100);
  let delivered = false;
  a.session.steer(JSON.stringify([{ say: 'I look at it' }]), () => (delivered = true));
  await tick(100);
  assert.equal(delivered, true);
  assert.match(a.text, /started\s*I look at it/);
  assert.equal(a.ends, 0);
  while (done.length) done.shift()!();
  await tick();
  while (done.length) done.shift()!();
  await tick();
  assert.deepEqual([a.ends, a.session.busy], [1, false]);
});

test('a turn that the agent begins because something has woken it also ends with what went wrong', async (t) => {
  const { done, side, begin } = withSide(t);
  const a = await begin();
  const ends: object[] = [];
  a.session.on('turnEnd', (e) => ends.push(e));
  side.woke!('another');
  assert.equal(a.session.busy, false);
  side.woke!('s1');
  assert.equal(a.session.busy, true);
  done.shift()!('You have hit your usage limit');
  await tick();
  assert.deepEqual([ends, a.session.busy], [[{ error: 'You have hit your usage limit', failure: { kind: 'limit' } }], false]);
});
