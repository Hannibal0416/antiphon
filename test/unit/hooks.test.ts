import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { HookGroup } from '@antiphon/shared/library/api';
import { hookRequest } from '@antiphon/core/library/chat';
import { addHook, listHooks, removeHook } from '@antiphon/core/library/hooks';
import { openHub } from '../helpers/hub';
import { installPlugin } from '../helpers/plugin';

function folder(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const at = (file: string) => path.join(root, file);
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };
  fs.mkdirSync(at('p'));
  return { at, put, get: (file: string) => fs.readFileSync(at(file), 'utf8'), places: { cwd: at('p'), configDir: at('u') } };
}
const one = (event: string, command: string) => JSON.stringify({ hooks: { [event]: [{ hooks: [{ type: 'command', command }] }] } });

test('lists hooks of the settings, of agents and skills, and of plugins', (t) => {
  const { at, put, places } = folder(t);
  const inside = 'hooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: ./check.sh';
  put('p/.claude/settings.json', one('Stop', 'a'));
  put('p/.claude/settings.local.json', '{ broken');
  put('u/settings.json', '{"disableAllHooks":true}');
  put('p/.claude/agents/qa.md', `---\nname: qa\ndescription: x\n${inside}\n---\n`);
  installPlugin(at('u'), 'team', at('team'));
  put('team/hooks/hooks.json', one('SessionStart', 'b'));
  put('team/agents/no.md', `---\nname: no\ndescription: x\n${inside}\n---\n`);
  put('team/skills/yes/SKILL.md', `---\nname: yes\ndescription: x\n${inside}\n---\n`);
  assert.deepEqual(
    listHooks(places).map((g) => [g.source, g.plugin, g.hooks.map((h) => `${h.event} ${h.run} ${h.owner ?? ''}`.trim()), !!g.problem, !!g.off]),
    [
      ['project', undefined, ['Stop a'], false, false],
      ['local', undefined, [], true, false],
      ['user', undefined, [], false, true],
      ['inside', undefined, ['Stop ./check.sh agent qa', 'Stop ./check.sh skill team:yes'], false, false],
      ['plugin', 'team', ['SessionStart b'], false, false],
    ],
  );
  const home = listHooks({ ...places, configDir: path.join(places.cwd, '.claude') });
  assert.deepEqual(
    home.slice(0, 2).map((g) => g.source),
    ['user', 'local'],
  );
});

test('adds and removes hooks and leaves the other settings alone', (t) => {
  const { at, put, get, places } = folder(t);
  const before =
    '{\n    "model": "opus",\n    "hooks": {\n        "Stop": [\n            {\n                "hooks": [\n                    {\n                        "type": "command",\n                        "command": "a",\n                        "timeout": 5\n                    }\n                ]\n            }\n        ]\n    }\n}\n';
  put('p/.claude/settings.json', before);
  const hook = { place: 'project' as const, event: 'PostToolUse', matcher: 'Edit|Write' };
  addHook(places, { ...hook, command: ' fmt ' });
  addHook(places, { ...hook, command: 'lint' });
  assert.deepEqual(JSON.parse(get('p/.claude/settings.json')).hooks.PostToolUse, [
    {
      matcher: 'Edit|Write',
      hooks: [
        { type: 'command', command: 'fmt' },
        { type: 'command', command: 'lint' },
      ],
    },
  ]);
  removeHook(places, { ...hook, run: 'fmt' });
  removeHook(places, { ...hook, run: 'lint' });
  assert.equal(get('p/.claude/settings.json'), before);
  assert.throws(() => removeHook(places, { ...hook, run: 'lint' }), /no longer exists/);

  addHook(places, { ...hook, place: 'user', matcher: '', command: 'x' });
  assert.deepEqual(JSON.parse(get('u/settings.json')), { hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'x' }] }] } });
  assert.throws(() => addHook(places, { ...hook, command: ' ' }), /needs a command/);
  put('p/.claude/settings.local.json', '{ // mine\n}');
  assert.throws(() => addHook(places, { ...hook, place: 'local', command: 'x' }), /not valid JSON/);
  assert.equal(get('p/.claude/settings.local.json'), '{ // mine\n}');
  fs.rmSync(at('p/.claude/settings.json'));
  fs.symlinkSync(at('u/settings.json'), at('p/.claude/settings.json'));
  assert.throws(() => addHook(places, { ...hook, command: 'x' }), /outside/);
});

test('the request for a hook says where it goes', () => {
  const made = hookRequest({ idea: 'format files' }, '/p/.claude/settings.json');
  assert.equal(made.text, 'Help me create a hook: format files');
  assert.match(made.note, /^<create_request>[\s\S]*settings file \/p\/\.claude\/settings\.json/);
  const old = hookRequest({ idea: '', hook: { event: 'Stop', matcher: '', run: 'x', file: '/t/hooks.json' } }, '');
  assert.match(old.note, /The hook is in \/t\/hooks\.json/);
});

test('the Hooks page shows, adds and removes hooks', async (t) => {
  const mine = { event: 'Stop', matcher: '', run: 'say done', file: '/p/s.json' };
  const start = { event: 'SessionStart', matcher: '', run: 'go', file: '/t/h.json' };
  const groups: HookGroup[] = [
    { source: 'project', file: '/p/s.json', hooks: [mine] },
    { source: 'user', file: '/u/s.json', hooks: [], off: true },
    { source: 'plugin', plugin: 'team', hooks: [start] },
  ];
  const p = await openHub('hooks', {
    'hooks.list': () => groups,
    'hooks.add': () => {},
    'hooks.remove': () => void (groups[0].hooks = []),
    'hooks.chat': () => {},
    'hub.confirm': () => true,
  });
  t.after(() => p.close());
  await p.settle(20);
  assert.deepEqual(
    p.all('.fold').map((f) => [f.querySelector('summary').textContent, f.open]),
    [
      ['This project1', true],
      ['Personal0', true],
      ['teamplugin · 1', false],
    ],
  );
  assert.match(p.text('.list'), /When Claude has finishedsay done.*When a conversation startsgo$/);
  assert.match(p.text('.detail'), /turned off.*When Claude has finished.*say done/);
  p.button('New hook').click();
  assert.equal(p.$('.detail > .field select').value, 'project');
  p.fill('.detail > .field select', 'user');
  p.fill('.chatBox textarea', 'format');
  p.button('Chat about it').click();
  p.button('Write it myself').click();
  p.fill('.byHand input:not(.command)', 'Edit');
  p.fill('.byHand .command', 'fmt');
  p.button('Add hook').click();
  p.all('.entry')[0].click();
  p.button('Chat about this').click();
  p.button('Remove').click();
  await p.settle(30);
  const asked = (name: string) => p.calls.filter((c) => c.name === name).map((c) => c.args[0]);
  assert.deepEqual(asked('hooks.chat'), [
    { idea: 'format', place: 'user' },
    { idea: '', place: 'project', hook: mine },
  ]);
  assert.deepEqual(asked('hooks.add'), [{ place: 'user', event: 'PostToolUse', matcher: 'Edit', command: 'fmt' }]);
  assert.deepEqual(asked('hooks.remove'), [{ place: 'project', event: 'Stop', matcher: '', run: 'say done' }]);
  assert.match(p.text('.fold'), /0No hooks yet/);
  assert.deepEqual(p.errors, []);
});
