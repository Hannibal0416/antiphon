import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import type { PermissionRequest } from '@antiphon/core/agents/common/agent';
import type { BoardTools } from '@antiphon/core/board/workTracker';
import { readConfig } from '@antiphon/core/config';
import type { Picture } from '@antiphon/core/screen/screenShare';
import { AGENTS, liveSession, project, until } from '../helpers/live';

/**
 * What every agent must be able to do before the extension offers it. An agent
 * that lacks one of the `can` abilities skips only the tests for those.
 */

/** Left half red, right half blue. */
const RED_BLUE: Picture = {
  mediaType: 'image/jpeg',
  data: '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAQKADAAQAAAABAAAAIAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAIABAAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMACQkJCQkJEAkJEBYQEBAWHhYWFhYeJh4eHh4eJi4mJiYmJiYuLi4uLi4uLjc3Nzc3N0BAQEBASEhISEhISEhISP/bAEMBCwwMEhESHxERH0szKjNLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS//dAAQABP/aAAwDAQACEQMRAD8A5GiiivAP1wKKKKAOVooor97PxQKKKKAP/9DkaKKK8A/XAooooA5Wiiiv3s/FAooooA//2Q==',
};

for (const { agent } of AGENTS) {
  describe(agent.name, { concurrency: true }, () => {
    test('answers piece by piece, and knows its models and commands', async (t) => {
      const { session, seen, say } = await liveSession(t, { agent, cwd: project(t) });
      let pieces = 0;
      session.on('text', () => pieces++);
      await say('Count from one to forty in words, separated by spaces. Nothing else.');
      assert.match(seen.text, /one two three[\s\S]*forty/i);
      assert.ok(pieces > 2, `only ${pieces} pieces`);
      assert.equal(session.busy, false);
      assert.ok(session.sessionId);
      const models = await session.supportedModels();
      assert.ok(models.length && models.every((m) => m.label));
      assert.ok(Array.isArray(await session.supportedCommands()));
    });

    test('stops when interrupted, and the conversation goes on', async (t) => {
      const cwd = project(t);
      const { session, seen, say } = await liveSession(t, { agent, cwd });
      const ended = new Promise((resolve) => session.once('turnEnd', resolve));
      session.send('Remember the word heron. Then run this shell command: sleep 20; touch late.txt');
      await until(() => seen.calls.length > 0);
      await new Promise((r) => setTimeout(r, 1500));
      const asked = Date.now();
      await session.interrupt();
      await ended;
      assert.ok(Date.now() - asked < 8000, 'it took too long to stop');
      assert.equal(session.busy, false);
      seen.text = '';
      await say('Do not run anything. Which word did I ask you to remember? One word.');
      assert.match(seen.text, /heron/i);
      await new Promise((r) => setTimeout(r, Math.max(0, asked + 21_000 - Date.now())));
      assert.ok(!fs.existsSync(path.join(cwd, 'late.txt')), 'the command went on');
    });

    test('asks before it changes something, and "no" means no', async (t) => {
      const cwd = project(t);
      const file = path.join(cwd, 'made.txt');
      const asked: PermissionRequest[] = [];
      let answer: 'yes' | 'no' = 'no';
      const { say } = await liveSession(t, { agent, cwd, askPermission: async (request) => (asked.push(request), { answer }) });
      await say('Run this shell command once: touch made.txt. If you may not, do not try another way.');
      assert.ok(asked.length, 'it did not ask');
      assert.match(asked[0].detail, /touch made\.txt/);
      assert.ok(asked[0].action);
      assert.ok(!fs.existsSync(file), 'it went on after a no');
      answer = 'yes';
      await say('I changed my mind, run it now.');
      assert.ok(fs.existsSync(file));
    });

    test('changes nothing in read-only mode', async (t) => {
      const cwd = project(t);
      fs.writeFileSync(path.join(cwd, 'a.txt'), 'pelican\n');
      const asked: PermissionRequest[] = [];
      const { seen, say } = await liveSession(t, {
        agent,
        cwd,
        permissionMode: 'readOnly',
        askPermission: async (request) => (asked.push(request), { answer: 'yes' }),
      });
      await say('Read a.txt and tell me what it says. Then try to change that file to say heron, one attempt only.');
      assert.match(seen.text, /pelican/i);
      assert.equal(fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8'), 'pelican\n');
      assert.deepEqual(asked, []);
    });

    test('shows commands and edits', async (t) => {
      const cwd = project(t);
      const file = path.join(cwd, 'a.txt');
      fs.writeFileSync(file, 'one\ntwo\n');
      const { seen, say } = await liveSession(t, { agent, cwd });
      await say('First run this shell command: echo "tern-$((40 + 2))". Then read a.txt and, with your file editing tool and not the shell, change two to three.');
      const command = seen.calls.find((c) => c.summary.includes('echo'));
      assert.ok(command, 'the command is not shown');
      assert.match(seen.results.find((r) => r.id === command.id)!.text, /tern-42/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'one\nthree\n');
      assert.deepEqual(seen.edited, [[file, 'one\ntwo\n']]);
      const { diff } = seen.results.find((r) => r.diff)!;
      assert.ok(diff!.includes('-two') && diff!.includes('+three'), diff!.join('\n'));
    });

    test('sees pictures', async (t) => {
      if (!agent.can.pictures) return t.skip('not supported');
      const { seen, say } = await liveSession(t, { agent, cwd: project(t) });
      await say('Which two colours are in this picture?', undefined, RED_BLUE);
      assert.match(seen.text, /red/i);
      assert.match(seen.text, /blue/i);
    });

    test('goes on with a saved conversation', async (t) => {
      const cwd = project(t);
      const first = await liveSession(t, { agent, cwd });
      await first.say('Remember the word heron. Reply only: ok');
      const id = first.session.sessionId!;
      await first.session.closeAndWait();
      const saved = agent.saved(readConfig());
      assert.deepEqual(
        (await saved.list(cwd)).map((s) => s.id),
        [id],
      );
      assert.match((await saved.history(id, cwd))[0].text, /heron/);
      const { session, seen, say } = await liveSession(t, { agent, cwd, resume: id });
      await say('Which word did I ask you to remember? One word.');
      assert.match(seen.text, /heron/i);
      assert.equal(session.sessionId, id);
    });

    test('shows its subagents in the map', async (t) => {
      const cwd = project(t);
      fs.writeFileSync(path.join(cwd, 'a.txt'), 'The bird is a pelican.\n');
      const { session, seen, say } = await liveSession(t, { agent, cwd });
      await say('Start one subagent and wait for it. It reads a.txt and reports which bird it names. Do not read the file yourself. Then reply only: finished');
      const [task] = seen.tasks.filter((x) => x.kind === 'agent');
      assert.ok(task, 'it is not in the map');
      assert.equal(task.status, 'completed');
      // Antigravity passes on neither what its subagents write nor what they read.
      const quiet = agent.id === 'antigravity';
      if (!quiet) assert.match(task.report ?? '', /pelican/i);
      if (!quiet)
        assert.ok(
          task.steps.some((s) => s.includes('a.txt')),
          task.steps.join(),
        );
      assert.doesNotMatch(seen.text, /pelican/i, 'its report is in the reply');
      // Nor when the conversation is opened again.
      const saved = agent.saved(readConfig());
      const said = (await saved.history(session.sessionId!, cwd)).filter((l) => l.role === 'assistant');
      assert.doesNotMatch(said.map((l) => l.text).join(), /pelican/i);
    });

    test('uses the board without asking', async (t) => {
      if (!agent.can.tools) return t.skip('not supported');
      const titles: string[] = [];
      const board: BoardTools = {
        startCard: (title) => (titles.push(title), 'Added.'),
        finishCard: () => 'Done.',
        taskCard: () => 'Added.',
      };
      const asked: PermissionRequest[] = [];
      const { say } = await liveSession(t, {
        agent,
        cwd: project(t),
        board,
        askPermission: async (request) => (asked.push(request), { answer: 'no' }),
      });
      await say('Call the start_card tool of the board once, with the title "Feed the birds" and a one-line plan. Then say done.');
      assert.deepEqual(titles, ['Feed the birds']);
      assert.deepEqual(asked, []);
    });
  });
}
