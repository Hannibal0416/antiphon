import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fromToml } from '@antiphon/core/agents/codex/toml';
import { isHelperTitle } from '@antiphon/core/agents/common/helpers';
import { withoutStartBlocks } from '@antiphon/core/agents/common/startBlocks';
import { getText } from '@antiphon/shared/library/frontmatter';
import { listCopies, makeCopies } from '@antiphon/core/library/copies';
import { copyCache, copyStorage, moveProjectFiles } from '../../apps/vscode/src/oldName';
import { listWorkflows, saveWorkflow } from '@antiphon/core/workflows/store';
import { TEMPLATES } from '../helpers/templates';

function files(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-old-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (f: string) => path.join(root, f);
  return {
    root,
    at,
    get: (f: string) => fs.readFileSync(at(f), 'utf8'),
    put: (f: string, text: string) => (fs.mkdirSync(path.dirname(at(f)), { recursive: true }), fs.writeFileSync(at(f), text)),
  };
}

test('runs, the inbox and the speech model are copied once, and never over what is there', (t) => {
  const x = files(t);
  x.put('s/local.claude-voice/runs/1.json', 'one');
  x.put('s/local.claude-voice/inbox/p.json', 'old inbox');
  x.put('s/me.antiphon/inbox/p.json', 'new inbox');
  x.put('s/you.antiphon/keep', '');
  x.put('s/local.antiphon/inbox/p.json', 'later inbox');
  x.put('.cache/claude-voice/ggml-base.bin', 'model');
  copyStorage(x.at('s/me.antiphon'));
  copyCache(x.root);
  copyStorage(x.at('s/you.antiphon'));
  assert.deepEqual([x.get('s/you.antiphon/inbox/p.json'), x.get('s/you.antiphon/runs/1.json')], ['later inbox', 'one'], 'the latest of two old ones counts');
  assert.deepEqual([x.get('s/me.antiphon/runs/1.json'), x.get('s/me.antiphon/inbox/p.json'), x.get('.cache/antiphon/ggml-base.bin')], ['one', 'new inbox', 'model']);
  assert.ok(fs.existsSync(x.at('s/local.claude-voice/runs/1.json')), 'the old version still works');
  assert.deepEqual(fs.readdirSync(x.at('s/me.antiphon')).sort(), ['inbox', 'runs']);
});

test('the folder in a project is moved, but nothing is replaced and no link followed', (t) => {
  const x = files(t);
  moveProjectFiles(x.at('none'));
  x.put('p/.agents/claude-voice/assistants/helper/assistant.md', 'a');
  moveProjectFiles(x.at('p'));
  assert.equal(x.get('p/.agents/antiphon/assistants/helper/assistant.md'), 'a');
  assert.deepEqual(fs.readdirSync(x.at('p/.agents')), ['antiphon']);

  x.put('p/.agents/claude-voice/assistants/other/assistant.md', 'b');
  x.put('p/.agents/claude-voice/board.json', '{}');
  moveProjectFiles(x.at('p'));
  assert.equal(x.get('p/.agents/antiphon/board.json'), '{}');
  assert.equal(x.get('p/.agents/claude-voice/assistants/other/assistant.md'), 'b', 'both have assistants, so both stay');

  x.put('out/board.json', 'x');
  fs.mkdirSync(x.at('q/.agents'), { recursive: true });
  fs.symlinkSync(x.at('out'), x.at('q/.agents/claude-voice'));
  moveProjectFiles(x.at('q'));
  assert.deepEqual([fs.readdirSync(x.at('q/.agents')), x.get('out/board.json')], [['claude-voice'], 'x']);
});

test('workflows with the old mark are read, not taken for edited by hand, and get the new one when saved', (t) => {
  const x = files(t);
  const places = { cwd: x.at('p'), configDir: x.at('c'), home: x.at('h') };
  fs.mkdirSync(places.cwd);
  const w = { ...structuredClone(TEMPLATES.find((x) => x.title === 'Build and review')!.workflow), name: 'flow', description: 'd' };
  const { file } = saveWorkflow(places, { source: 'project', workflow: w });
  // As the old version wrote it, with its checksum.
  const body = fs.readFileSync(file, 'utf8').replace(/<!-- antiphon-workflow [0-9a-f]+$/m, '<!-- claude-voice-workflow ');
  const sum = createHash('sha256').update(body.trimEnd()).digest('hex').slice(0, 12);
  fs.writeFileSync(file, body.replace('<!-- claude-voice-workflow ', `<!-- claude-voice-workflow ${sum}`));
  const [found] = listWorkflows(places.cwd, places.configDir, places.home);
  assert.deepEqual([found.name, found.editedByHand, found.outdated], ['flow', false, true]);
  saveWorkflow(places, { file, source: 'project', workflow: found });
  assert.match(fs.readFileSync(file, 'utf8'), /<!-- antiphon-workflow \w{12}\n/);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /claude-voice/);
});

test('copies with the old mark are still ours, and hooks for Copilot stay in their file', (t) => {
  const x = files(t);
  const places = {
    cwd: x.at('p'),
    configDir: x.at('h/.claude'),
    home: x.at('h'),
    copilotHome: x.at('h/.copilot'),
    codexHome: x.at('h/.codex'),
    grokHome: x.at('h/.grok'),
    opencodeHome: x.at('h/.config/opencode'),
    piHome: x.at('h/.pi/agent'),
  };
  x.put('h/.claude/agents/qa.md', '---\nname: qa\ndescription: d\n---\nTest.\n');
  x.put('h/.claude/settings.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'fmt' }] }] } }));
  const wanted = listCopies(places, ['copilot', 'codex']).flatMap((r) => (['copilot', 'codex'] as const).map((to) => ({ kind: r.kind, key: r.key, name: r.name, source: r.source, to })));
  assert.deepEqual(makeCopies(places, wanted), []);
  const copy = 'h/.codex/agents/qa.toml';
  x.put(copy, x.get(copy).replace('# antiphon-copy', '# claude-voice-copy'));
  fs.renameSync(x.at('h/.copilot/hooks/antiphon.json'), x.at('h/.copilot/hooks/claude-voice.json'));
  const states = () => listCopies(places, ['copilot', 'codex']).map((r) => [r.kind, r.to.copilot?.state, r.to.codex?.state]);
  assert.deepEqual(states(), [
    ['agent', 'copied', 'copied'],
    ['hook', 'copied', 'copied'],
  ]);
  assert.deepEqual(makeCopies(places, wanted), []);
  assert.deepEqual(fs.readdirSync(x.at('h/.copilot/hooks')), ['claude-voice.json'], 'not a second time, or it would run twice');
  x.put('h/.claude/agents/qa.md', '---\nname: qa\ndescription: d\n---\nTest twice.\n');
  makeCopies(places, wanted);
  assert.match(x.get(copy), /^# antiphon-copy agent/);
});

test('what is said under the old name is still understood', () => {
  assert.equal(withoutStartBlocks('Go.\n```claude-voice-start\n{"with":"codex","agent":"a","description":"d","prompt":"p"}\n```\nDone.'), 'Go.\nDone.');
  assert.ok(isHelperTitle('[Claude Voice team] Step 1') && isHelperTitle('[Antiphon team] Step 1') && !isHelperTitle('Claude Voice') && !isHelperTitle(undefined));
  assert.equal(getText(fromToml('# claude-voice "color: red"\nname = "a"\n', 'a').file, 'color'), 'red');
});
