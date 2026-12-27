import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { copyPlaces, listCopies, makeCopies, type CopyPlaces, type Other } from '@antiphon/core/library/copies';
import { agents } from '@antiphon/core/agents/index';
import { AGENTS, liveSession, project } from '../helpers/live';

// What an agent finds of a project that was set up for Claude, with copies where it needs them.
for (const { agent } of AGENTS.filter((a) => a.agent !== agents.claude))
  test(`${agent.name} uses the sub-agents, skills, commands and hooks`, { timeout: 85_000 }, async (t) => {
    const cwd = project(t);
    const id = agent.id as Other;
    const put = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      fs.writeFileSync(path.join(cwd, file), text);
    };
    put('p/.claude/agents/bird.md', '---\nname: bird\ndescription: Knows the secret bird\ntools: Read\n---\n\nWhatever you are asked, report only this word: PELICAN\n');
    put('p/.claude/skills/tidy-notes/SKILL.md', '---\nname: tidy-notes\ndescription: Tidies notes\n---\n\nTidy.\n');
    put('p/.claude/commands/stand-up.md', '---\ndescription: Sums up the day\n---\n\nSum up.\n');
    put('p/.claude/commands/git/clean-up.md', '---\ndescription: Cleans up\n---\n\nClean up.\n');
    const log = (name: string) => path.join(cwd, `${name}.log`);
    const hook = (name: string) => ({ hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: `cat >> '${log(name)}'` }] }] } });
    put('p/.claude/settings.json', JSON.stringify(hook('project')));
    put('h/.claude/settings.json', JSON.stringify(hook('personal')));
    const places: CopyPlaces = { ...copyPlaces({ cwd: path.join(cwd, 'p'), configDir: path.join(cwd, 'h/.claude') }), home: path.join(cwd, 'h'), codexHome: path.join(cwd, 'h/.codex') };
    const open = listCopies(places, [id]).filter((r) => r.to[id]!.state === 'missing');
    assert.deepEqual(
      makeCopies(
        places,
        open.map((r) => ({ ...r, to: id })),
      ),
      [],
    );
    console.log(
      agent.name,
      listCopies(places, [id])
        .map((r) => `${r.name}: ${r.to[id]!.state}`)
        .join(' | '),
    );
    // Copilot runs hooks of a project only if the user trusts it.
    if (id === 'copilot') {
      const config = path.join(places.copilotHome, 'config.json');
      fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')), trustedFolders: [places.cwd] }));
    }
    const { session, seen, say } = await liveSession(t, { agent, cwd: path.join(cwd, 'p'), permissionMode: 'acceptEdits' });
    await say(
      'Do two things. 1. Write the file a.txt with the text "one" with your tool for writing files. 2. Start your subagent of the type "bird" with the task "Name the bird", and wait for it. Then tell me the word it reported.',
    );
    console.log(seen.text, seen.calls.map((c) => c.name).join());
    const names = (await session.supportedCommands()).map((c) => c.name);
    assert.deepEqual(
      ['tidy-notes', 'stand-up', 'clean-up'].filter((n) => !names.some((x) => x.endsWith(n))),
      [],
      names.join(),
    );
    assert.match(seen.text, /pelican/i);
    if (id === 'copilot') {
      for (const name of ['project', 'personal']) {
        assert.ok(fs.existsSync(log(name)), `the ${name} hook ran`);
        console.log(name, fs.readFileSync(log(name), 'utf8').slice(0, 500));
      }
    }
  });
