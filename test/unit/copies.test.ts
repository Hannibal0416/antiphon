import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { CopyItem, CopyRow } from '@antiphon/shared/library/api';
import { listCopies, makeCopies, removeCopy, type CopyPlaces, type Other } from '@antiphon/core/library/copies';
import { parseFrontmatter, getText } from '@antiphon/shared/library/frontmatter';
import { openHub } from '../helpers/hub';

const ALL: Other[] = ['copilot', 'codex', 'antigravity'];

function setup(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'copies-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (file: string) => path.join(root, file);
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };
  fs.mkdirSync(at('p'));
  const places: CopyPlaces = {
    cwd: at('p'),
    configDir: at('h/.claude'),
    home: at('h'),
    copilotHome: at('h/.copilot'),
    codexHome: at('h/.codex'),
    grokHome: at('h/.grok'),
    opencodeHome: at('h/.config/opencode'),
    piHome: at('h/.pi/agent'),
  };
  const rows = () => listCopies(places, ALL);
  const row = (name: string) => rows().find((r) => r.name === name)!;
  const states = (name: string) => ALL.map((id) => row(name).to[id]!.state).join(' ');
  const item = (name: string, to: Other): CopyItem => ({ ...row(name), to });
  const make = (name: string, ...to: Other[]) =>
    makeCopies(
      places,
      to.map((id) => item(name, id)),
    );
  const trash = async (file: string) => fs.rmSync(file, { recursive: true });
  return { at, put, get: (f: string) => fs.readFileSync(at(f), 'utf8'), places, rows, row, states, item, make, remove: (name: string, to: Other) => removeCopy(places, item(name, to), trash) };
}

test('sub-agents become what each agent expects', async (t) => {
  const x = setup(t);
  x.put('p/.claude/agents/qa.md', '---\nname: qa\ndescription: Tests "it"\ntools: Read, Bash(npm:*), mcp__db__query, mcp__web\nmodel: opus\nskills: tidy\n---\n\nRun C:\\new """now""".\n');
  x.put('h/.claude/agents/look.md', '---\nname: look\ndescription: Looks\ntools: Read, Grep\nruns-with: copilot\nruns-with-model: gpt-6-luna\n---\n\nLook.\n');
  assert.equal(x.states('qa'), 'reads missing missing');
  assert.deepEqual(x.make('qa', ...ALL), []);
  assert.equal(x.states('qa'), 'reads copied copied');
  assert.match(
    x.get('p/.codex/agents/qa.toml'),
    /^# antiphon-copy agent \w{12}\nname = "qa"\ndescription = "Tests \\"it\\""\ndeveloper_instructions = """\nRun C:\\\\new ""\\"now""\\"\.\n\nUse these skills: tidy\.\n"""\n$/,
  );
  const f = parseFrontmatter(x.get('p/.agents/agents/qa.md'));
  assert.deepEqual([getText(f, 'name'), getText(f, 'description'), getText(f, 'tools'), getText(f, 'model')], ['qa', 'Tests "it"', undefined, undefined]);
  assert.deepEqual(x.make('look', ...ALL), []);
  const copilot = x.get('h/.copilot/agents/look.agent.md');
  assert.match(copilot, /tools: Read, Grep\nmodel: gpt-6-luna\n/);
  assert.doesNotMatch(copilot, /runs-with/);
  assert.match(x.get('h/.codex/agents/look.toml'), /do not change any files/);
  assert.match(x.get('h/.gemini/config/agents/look.md'), /do not change any files/);
});

test('a copy is updated or removed, but never one that is not ours or was changed', async (t) => {
  const x = setup(t);
  const text = (s: string) => `---\nname: qa\ndescription: Tests\n---\n\n${s}\n`;
  x.put('p/.claude/agents/qa.md', text('One.'));
  x.make('qa', 'codex', 'antigravity');
  x.put('p/.claude/agents/qa.md', text('Two.'));
  assert.equal(x.states('qa'), 'reads old old');
  assert.deepEqual(x.make('qa', 'codex'), []);
  assert.match(x.get('p/.codex/agents/qa.toml'), /Two\./);
  x.put('p/.agents/agents/qa.md', x.get('p/.agents/agents/qa.md').replace('One', 'Mine'));
  assert.equal(x.states('qa'), 'reads copied changed');
  assert.match(x.make('qa', 'antigravity')[0], /qa: the copy was changed by hand/);
  await assert.rejects(x.remove('qa', 'antigravity'), /not a copy/);
  await x.remove('qa', 'codex');
  x.put('p/.codex/agents/qa.toml', 'name = "qa"\n');
  assert.equal(x.states('qa'), 'reads taken changed');
  assert.match(x.make('qa', 'codex')[0], /another one with this name/);
  assert.equal(x.get('p/.codex/agents/qa.toml'), 'name = "qa"\n');
  assert.throws(
    () =>
      makeCopies(x.places, [{ kind: 'agent', key: '/etc/passwd', name: 'x', source: 'project', to: 'codex' }]).forEach((p) => {
        throw new Error(p);
      }),
    /no longer exists/,
  );
});

test('a skill goes with all its files, once for all agents', (t) => {
  const x = setup(t);
  x.put('h/.claude/skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Tidies\n---\n\nTidy $ARGUMENTS.\n');
  x.put('h/.claude/skills/tidy/scripts/run.sh', 'echo 1\n');
  fs.chmodSync(x.at('h/.claude/skills/tidy/scripts/run.sh'), 0o755);
  assert.equal(x.states('tidy'), 'missing missing missing');
  assert.deepEqual(x.make('tidy', ...ALL), []);
  assert.equal(x.states('tidy'), 'copied copied copied');
  const skill = x.get('h/.agents/skills/tidy/SKILL.md');
  assert.match(skill, /^---\n# antiphon-copy skill \w{12}\nname: tidy\n[\s\S]*stands for what the user wrote[\s\S]*Tidy \$ARGUMENTS/);
  assert.equal(fs.statSync(x.at('h/.agents/skills/tidy/scripts/run.sh')).mode & 0o111, 0o111);
  fs.rmSync(x.at('h/.claude/skills/tidy/scripts/run.sh'));
  x.put('h/.claude/skills/tidy/more.md', 'x');
  assert.equal(x.states('tidy'), 'old old old');
  x.make('tidy', 'codex');
  assert.deepEqual([fs.existsSync(x.at('h/.agents/skills/tidy/scripts/run.sh')), x.get('h/.agents/skills/tidy/more.md'), x.states('tidy')], [false, 'x', 'copied copied copied']);

  // Installed by a program that keeps skills there and links to them.
  x.put('h/.agents/skills/linked/SKILL.md', '---\nname: linked\ndescription: d\n---\nx\n');
  fs.symlinkSync(x.at('h/.agents/skills/linked'), x.at('h/.claude/skills/linked'));
  assert.equal(x.states('linked'), 'reads reads reads');
  x.put('p/.claude/skills/bad/SKILL.md', '---\nname: bad\ndescription: d\n---\nx\n');
  fs.symlinkSync('/etc/hosts', x.at('p/.claude/skills/bad/hosts'));
  assert.equal(x.states('bad'), 'reads no no', 'a link is not followed');
  x.put('p/.claude/skills/ok/SKILL.md', '---\nname: ok\ndescription: d\n---\nx\n');
  fs.symlinkSync(x.at('h'), x.at('p/.agents'));
  assert.match(x.make('ok', 'codex')[0], /outside/);
});

test('commands become skills', (t) => {
  const x = setup(t);
  x.put('p/.claude/commands/standup.md', '---\ndescription: Sums up\n---\n\nSum up !`git log`.\n');
  x.put('p/.claude/commands/git/tidy.md', 'Tidy the branch.\n');
  assert.equal(x.states('/standup'), 'reads missing missing');
  assert.equal(x.states('/git:tidy'), 'missing missing missing');
  x.make('/standup', 'antigravity');
  x.make('/git:tidy', 'copilot');
  assert.match(x.get('p/.agents/skills/standup/SKILL.md'), /name: standup\ndescription: Sums up\n[\s\S]*run it first/);
  assert.match(x.get('p/.agents/skills/git-tidy/SKILL.md'), /name: git-tidy\ndescription: Tidy the branch\.\n/);
  x.put('p/.claude/skills/standup/SKILL.md', '---\nname: standup\ndescription: Other\n---\nx\n');
  assert.equal(x.states('standup'), 'reads taken taken', 'the skill does not replace the command');
});

test('hooks are added to what is there, where that can work', async (t) => {
  const x = setup(t);
  const hook = (event: string, command: string, more: object = {}, matcher?: string) => ({ [event]: [{ ...(matcher && { matcher }), hooks: [{ type: 'command', command, ...more }] }] });
  x.put(
    'p/.claude/settings.json',
    JSON.stringify({
      hooks: {
        ...hook('PreToolUse', '"$CLAUDE_PROJECT_DIR"/check.sh', { timeout: 5 }, 'Bash'),
        ...hook('Notification', 'say hi'),
        ...hook('Stop', 'x', { async: true }),
        ...hook('PostToolUse', 'y', {}, 'WebFetch'),
      },
    }),
  );
  x.put('h/.claude/settings.json', JSON.stringify({ hooks: hook('PostToolUse', 'fmt', {}, 'Edit|Write') }));
  x.put('p/.codex/hooks.json', JSON.stringify({ description: 'mine', hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'theirs' }] }] } }));
  const check = 'PreToolUse (Bash): "$CLAUDE_PROJECT_DIR"/check.sh';
  const format = 'PostToolUse (Edit|Write): fmt';
  assert.deepEqual([check, 'Notification: say hi', 'Stop: x', 'PostToolUse (WebFetch): y', format].map(x.states), [
    'reads missing no',
    'reads no no',
    'reads no no',
    'reads no no',
    'missing missing no',
  ]);
  assert.match(x.row(check).to.codex!.why!, /approved it there/);
  assert.deepEqual(x.make(check, 'codex'), []);
  assert.deepEqual(x.make(format, 'copilot'), []);
  const codex = JSON.parse(x.get('p/.codex/hooks.json'));
  assert.deepEqual([codex.description, codex.hooks.PreToolUse.length, codex.hooks.PreToolUse[1].matcher, codex.hooks.PreToolUse[1].hooks[0].timeout], ['mine', 2, 'Bash', 5]);
  assert.match(codex.hooks.PreToolUse[1].hooks[0].command, /^export CLAUDE_PROJECT_DIR=.*; "\$CLAUDE_PROJECT_DIR"\/check\.sh$/);
  assert.deepEqual(JSON.parse(x.get('h/.copilot/hooks/antiphon.json')), { version: 1, hooks: { PostToolUse: [{ type: 'command', matcher: 'Edit|Write', command: 'fmt', timeoutSec: 600 }] } });
  assert.deepEqual([x.states(check), x.states(format)], ['reads copied no', 'copied missing no']);
  await x.remove(check, 'codex');
  assert.equal(JSON.parse(x.get('p/.codex/hooks.json')).hooks.PreToolUse.length, 1);
  x.put('p/.codex/hooks.json', '{ oops');
  assert.match(x.make(check, 'codex')[0], /can't be read/);
  assert.equal(x.get('p/.codex/hooks.json'), '{ oops');
});

test('Pi gets its subagents with its own names for the tools, and the skills in the folder for all', (t) => {
  const x = setup(t);
  x.put('h/.claude/agents/look.md', '---\nname: look\ndescription: Looks\ntools: Read, Glob, Bash(git log:*), WebFetch, mcp__my-docs__find\nmodel: opus\n---\n\nLook.\n');
  x.put('h/.claude/agents/web.md', '---\nname: web\ndescription: Looks things up\ntools: WebFetch\n---\n\nLook.\n');
  x.put('h/.claude/skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Tidies\n---\nx\n');
  const rows = listCopies(x.places, ['pi']);
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.name, r.to.pi!.state])), { look: 'missing', web: 'missing', tidy: 'missing' });
  assert.deepEqual(
    makeCopies(
      x.places,
      rows.map((r) => ({ ...r, to: 'pi' as const })),
    ),
    [],
  );
  assert.match(x.get('h/.pi/agent/agents/look.md'), /^tools: read, find, bash, mcp__my_docs__find$/m);
  assert.doesNotMatch(x.get('h/.pi/agent/agents/look.md'), /opus/);
  assert.match(x.get('h/.pi/agent/agents/web.md'), /^tools: read$/m, 'without the setting, it would have all tools');
  assert.match(x.get('h/.agents/skills/tidy/SKILL.md'), /name: tidy/);
});

test("OpenCode reads the skills in Claude's folders, and gets its subagents in a form that it takes", (t) => {
  const x = setup(t);
  x.put('h/.claude/agents/look.md', '---\nname: look\ndescription: Looks\ntools: Read, Grep\nmodel: opus\n---\n\nLook.\n');
  x.put('h/.claude/skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Tidies\n---\nx\n');
  x.put('h/.claude/commands/sum.md', 'Sum up.\n');
  x.put('h/.claude/settings.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'fmt' }] }] } }));
  const rows = listCopies(x.places, ['opencode']);
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.name, r.to.opencode!.state])), { look: 'missing', tidy: 'reads', '/sum': 'missing', 'Stop: fmt': 'no' });
  assert.match(rows.find((r) => r.name === 'Stop: fmt')!.to.opencode!.why!, /plugins/);
  assert.deepEqual(makeCopies(x.places, [{ ...rows.find((r) => r.name === 'look')!, to: 'opencode' }]), []);
  const copy = x.get('h/.config/opencode/agents/look.md');
  assert.match(copy, /^mode: subagent$/m);
  // With these, it would skip the file.
  assert.doesNotMatch(copy, /^(?:tools|model):/m);
});

test("Grok reads what is in Claude's folders, unless they are not in the usual place", (t) => {
  const x = setup(t);
  const states = (places = x.places) => Object.fromEntries(listCopies(places, ['grok']).map((r) => [r.name, r.to.grok!.state]));
  const fill = (dir: string) => {
    x.put(`${dir}/agents/look.md`, '---\nname: look\ndescription: Looks\ntools: Read, Grep\nskills: tidy\nmodel: opus\n---\n\nLook.\n');
    x.put(`${dir}/skills/tidy/SKILL.md`, '---\nname: tidy\ndescription: Tidies\n---\nx\n');
    x.put(`${dir}/commands/git/sum.md`, 'Sum up.\n');
    x.put(`${dir}/settings.json`, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'fmt' }] }], PermissionRequest: [{ hooks: [{ type: 'command', command: 'say' }] }] } }));
  };
  fill('h/.claude');
  x.put('p/.agents/agents/mine.md', '---\nname: mine\ndescription: d\n---\nx\n');
  assert.deepEqual(states(), { mine: 'missing', look: 'reads', tidy: 'reads', '/git:sum': 'missing', 'Stop: fmt': 'reads', 'PermissionRequest: say': 'no' });
  assert.match(listCopies(x.places, ['grok']).find((r) => r.name === 'Stop: fmt')!.to.grok!.why!, /a folder that you trust/);

  fill('h/work');
  const places = { ...x.places, configDir: x.at('h/work') };
  assert.deepEqual(states(places), { mine: 'missing', look: 'missing', tidy: 'missing', '/git:sum': 'missing', 'Stop: fmt': 'missing', 'PermissionRequest: say': 'no' });
  const wanted = listCopies(places, ['grok']).filter((r) => r.to.grok!.state === 'missing');
  assert.deepEqual(
    makeCopies(
      places,
      wanted.map((r) => ({ ...r, to: 'grok' as const })),
    ),
    [],
  );
  const agent = parseFrontmatter(x.get('h/.grok/agents/look.md'));
  assert.deepEqual([getText(agent, 'tools'), getText(agent, 'skills'), getText(agent, 'model'), agent.body.trim()], ['Read, Grep', 'tidy', undefined, 'Look.']);
  assert.deepEqual(JSON.parse(x.get('h/.grok/hooks/antiphon.json')), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'fmt' }] }] } });
  assert.ok(fs.existsSync(x.at('p/.grok/agents/mine.md')));
});

test('the page shows who has what, and copies hooks only one by one', async (t) => {
  const row = (kind: CopyRow['kind'], name: string, to: CopyRow['to']): CopyRow => ({ kind, key: name, name, source: 'project', file: `/p/${name}`, to });
  const rows = [
    row('agent', 'qa', { copilot: { state: 'reads' }, antigravity: { state: 'missing', path: '/p/.agents/agents/qa.md' } }),
    row('hook', 'Stop: x', { copilot: { state: 'missing', path: '/h' }, antigravity: { state: 'no', why: 'Other input.' } }),
  ];
  let ids = ['claude'];
  const p = await openHub('copies', {
    'accounts.signedIn': () => ids as never,
    'copies.list': () => rows,
    'copies.make': () => ['qa: no room'],
    'hub.confirm': () => true,
  });
  t.after(() => p.close());
  assert.match(p.text('.page-copies'), /not signed in to another agent/);
  ids = ['claude', 'copilot', 'antigravity'];
  p.post({ type: 'changed', topic: 'signedIn' });
  await p.settle(20);
  assert.equal(p.button('Copilot has everything').disabled, true, 'a hook is not counted');
  const of = (key: string) => (p.button(key).click(), p.text('.detail'));
  assert.match(of('qa'), /Copilot reads it already.*Antigravity does not have it/);
  assert.match(of('Stop: x'), /Antigravity can't use it.*Other input\./);
  p.button('Everything').click();
  p.button('Copy all to Antigravity (1)').click();
  await p.settle(20);
  assert.deepEqual(
    p.calls.filter((c) => c.name === 'copies.make').map((c) => c.args[0].items),
    [[{ kind: 'agent', key: 'qa', name: 'qa', source: 'project', to: 'antigravity' }]],
  );
  assert.match(p.text('#problem'), /qa: no room/);
  assert.deepEqual(p.errors, []);
});

test('the page also offers a link for Claude, if something is not in its folders', async () => {
  const rows: CopyRow[] = [
    { kind: 'agent', key: 'qa', name: 'qa', source: 'project', file: '/p/.agents/agents/qa.md', to: { claude: { state: 'missing', path: '/p/.claude/agents/qa.md' } } },
    { kind: 'agent', key: 'dev', name: 'dev', source: 'project', file: '/p/.agents/agents/dev.md', to: { claude: { state: 'linked', path: '/p/.claude/agents/dev.md' } } },
    { kind: 'workflow', key: 'flow', name: 'flow', source: 'project', file: '/p/.agents/commands/flow.md', to: { claude: { state: 'linked', path: '/x' } } },
  ];
  const p = await openHub('copies', {
    'accounts.signedIn': () => ['claude'] as never,
    'copies.list': () => rows,
    'copies.make': () => [],
    'copies.remove': () => undefined,
    'hub.confirm': () => true,
  });
  try {
    assert.match(p.text('.list'), /Workflows.*flow/);
    p.button('Link all to Claude (1)').click();
    await p.settle(20);
    assert.deepEqual(
      p.calls.filter((c) => c.name === 'copies.make').map((c) => c.args[0].items.map((i: CopyItem) => [i.key, i.to])),
      [[['qa', 'claude']]],
    );
    p.button('qa').click();
    assert.match(p.text('.detail'), /Claude does not have it/);
    p.button('dev').click();
    assert.match(p.text('.detail'), /Claude has a link to it/);
    p.button('Remove').click();
    await p.settle(20);
    assert.match(p.calls.find((c) => c.name === 'hub.confirm' && /Remove/.test(c.args[0].message))!.args[0].detail, /original stays/);
    assert.equal(p.calls.filter((c) => c.name === 'copies.remove').length, 1);
    assert.deepEqual(p.errors, []);
  } finally {
    p.close();
  }
});
