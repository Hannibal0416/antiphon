import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { chatRequest } from '@antiphon/core/library/chat';
import { listSkills, saveSkillSettings } from '@antiphon/core/library/skills';
import { stripEditorNotes } from '@antiphon/core/editor/editorNote';
import { fakeConversation } from '../helpers/conversation';
import { openHub } from '../helpers/hub';
import { installPlugin } from '../helpers/plugin';

test('lists the skills of the project and personal ones', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const add = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  add('p/.claude/skills/notes/SKILL.md', '---\nname: notes\ndescription: Writes: notes\n---\nText');
  add('p/.claude/skills/other/README.md', 'not a skill');
  add('u/skills/mine/SKILL.md', 'no settings');
  const skills = listSkills({ cwd: path.join(root, 'p'), configDir: path.join(root, 'u') });
  assert.deepEqual(
    skills.map((s) => [s.source, s.name, s.description]),
    [
      ['project', 'notes', 'Writes: notes'],
      ['user', 'mine', ''],
    ],
  );
});

test('the request shows only what the user said; the rest is a note for Claude', async () => {
  const agent = chatRequest({ what: 'agent', idea: ' check links ', source: 'project' }, { dir: '/p/.claude/agents' });
  assert.equal(agent.text, 'Help me create an agent: check links');
  assert.match(agent.note, /skill-creator[\s\S]*Do not create a SKILL\.md[\s\S]*\/p\/\.claude\/agents\/<name>\.md/);
  const skill = chatRequest({ what: 'skill', idea: '', source: 'user', file: '/u/skills/x/SKILL.md' }, { name: 'x', dir: '/u/skills' });
  assert.equal(skill.text, "Let's improve the skill x.");
  assert.match(skill.note, /\/u\/skills\/x\/SKILL\.md\. Read it first/);
  assert.doesNotMatch(skill.note, /subagent/);

  const c = fakeConversation();
  c.conversation.setReplyMode('voice');
  await c.conversation.sendText('hi');
  await c.conversation.sendText(agent.text, agent.note);
  assert.deepEqual([c.sent[1].text, c.sent[1].context], [agent.text, agent.note]);
  assert.equal(stripEditorNotes(`${agent.note}\n${agent.text}`), agent.text);
});

test('the Skills page makes new skills and improves existing ones', async (t) => {
  const asked: any[] = [];
  const p = await openHub('skills', {
    'skills.list': () => ({
      skills: [{ name: 'notes', description: 'Writes notes', settings: 'name: notes', file: '/p/notes/SKILL.md', source: 'project', editable: true }],
      sources: ['project', 'user'],
    }),
    'agents.chat': (x) => void asked.push(x),
  });
  t.after(() => p.close());
  await p.settle(20);
  p.button('New skill').click();
  p.fill('.detail > .field select', 'user');
  p.fill('.chatBox textarea', 'write release notes');
  p.button('Chat about it').click();
  p.$('.entry').click();
  p.button('Chat about this').click();
  await p.settle(20);
  assert.deepEqual(asked, [
    { what: 'skill', idea: 'write release notes', source: 'user' },
    { what: 'skill', idea: '', source: 'project', file: '/p/notes/SKILL.md' },
  ]);
});

test('saves the settings of a skill and leaves its text alone', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skills-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const file = path.join(root, '.claude/skills/notes/SKILL.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '---\nname: notes\ndescription: Notes\n---\n\nText\n\n---\nmore\n');
  const places = { cwd: root, configDir: path.join(root, 'u') };
  const before = 'name: notes\ndescription: Notes';
  saveSkillSettings(places, { file, before, settings: `${before}\nuser-invocable: false` });
  assert.equal(fs.readFileSync(file, 'utf8'), '---\nname: notes\ndescription: Notes\nuser-invocable: false\n---\n\nText\n\n---\nmore\n');
  assert.throws(() => saveSkillSettings(places, { file, before, settings: before }), /changed in the meantime/);
  assert.throws(() => saveSkillSettings(places, { file: '/etc/hosts', before, settings: before }), /no longer exists/);
});

test('lists the skills of plugins; those of installed ones are read-only', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skills-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const add = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const story = '---\nname: story\ndescription: Stories\n---\n\nText';
  add('p/.claude/skills/story/SKILL.md', story);
  add('theirs/skills/story/SKILL.md', story);
  installPlugin(path.join(root, 'u'), 'theirs', path.join(root, 'theirs'));
  add('secret.md', '---\ndescription: Secret\n---\n');
  fs.mkdirSync(path.join(root, 'p/.claude/skills/linked'));
  fs.symlinkSync(path.join(root, 'secret.md'), path.join(root, 'p/.claude/skills/linked/SKILL.md'));
  const places = { cwd: path.join(root, 'p'), configDir: path.join(root, 'u') };
  assert.deepEqual(
    listSkills(places).map((s) => [s.source, s.plugin, s.name, s.editable]),
    [
      ['project', undefined, 'linked', true],
      ['project', undefined, 'story', true],
      ['plugin', 'theirs', 'story', false],
    ],
  );
  const save = (file: string, before = 'name: story\ndescription: Stories') => saveSkillSettings(places, { file: path.join(root, file), before, settings: 'description: New' });
  save('p/.claude/skills/story/SKILL.md');
  assert.equal(fs.readFileSync(path.join(root, 'p/.claude/skills/story/SKILL.md'), 'utf8'), '---\ndescription: New\n---\n\nText');
  assert.throws(() => save('theirs/skills/story/SKILL.md'), /installed plugin theirs/);
  assert.throws(() => save('p/.claude/skills/linked/SKILL.md', 'description: Secret'));
  assert.match(fs.readFileSync(path.join(root, 'secret.md'), 'utf8'), /Secret/);
});

test('the Skills page groups skills by plugin', async (t) => {
  const skill = (plugin: string) => ({ name: 'story', description: '', settings: '', file: `/${plugin}/SKILL.md`, source: 'plugin' as const, plugin, editable: false });
  const more = [skill('mine'), skill('theirs')];
  const p = await openHub('skills', { 'skills.list': () => ({ skills: more, sources: ['project', 'user'] }) });
  t.after(() => p.close());
  await p.settle(20);
  const groups = () => p.all('.fold').map((f) => [f.querySelector('summary').textContent, f.open]);
  assert.deepEqual(groups(), [
    ['This project0', true],
    ['Personal0', true],
    ['mineplugin · 1', false],
    ['theirsplugin · 1', false],
  ]);
  assert.match(p.text('.list'), /minep.*story.*theirsp.*story$/);
  assert.equal(p.text('.head h2'), 'mine:story');
  assert.match(p.text('.detail'), /can only be read here/);
  assert.equal(p.$('.detail textarea'), null);
  // What was opened stays open when the list changes.
  p.all('summary')[2].click();
  more.push(skill('mine'));
  p.post({ type: 'changed', topic: 'agents' });
  await p.settle(20);
  assert.deepEqual(groups()[2], ['mineplugin · 2', true]);
});
