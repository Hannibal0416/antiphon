import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type { Run } from '@antiphon/shared/runs/api';
import { agentNamed, chatForHandover, chatForResume, diffOf, inRunChat, handedOver, handoverNote, needsHandover } from '@antiphon/core/runs/handover';

const RUN: Run = {
  id: '1a2b3c4d-0000',
  workflow: '/fix-bug',
  title: 'Fix the login',
  request: 'The login fails with a 500',
  agent: 'claude',
  model: 'claude-opus-4-7',
  session: 'old-session',
  steps: [
    { title: 'Find the cause', agents: ['Explore'] },
    { title: 'Fix it', agents: ['dev'] },
    { title: 'Test', agents: ['qa'] },
  ],
  at: 1,
  state: 'failed',
  problem: 'the token limit is reached (429)',
  failure: { kind: 'limit', resetsAt: 5 },
  folder: '/p/app',
  plan: '1. Find it\n2. Fix it',
  started: 100,
  updated: 200,
  agents: [
    { id: 'a', name: 'Explore', title: 'Look for the cause', status: 'completed', started: 1, report: 'The session cookie is not set' },
    { id: 'b', name: 'dev', title: 'Fix', status: 'stopped', started: 2 },
  ],
  files: [
    { path: 'src/login.ts', made: false },
    { path: 'src/cookie.ts', made: true },
  ],
};

test('swap: another agent leads from now on, for this run only, and who led it before is kept', () => {
  const next = handedOver(RUN, 'codex', 'gpt-5', 300);
  assert.deepEqual([next.agent, next.model, next.session, next.handover], ['codex', 'gpt-5', undefined, true]);
  assert.deepEqual(next.leads, [
    { agent: 'claude', model: 'claude-opus-4-7', session: 'old-session', from: 100 },
    { agent: 'codex', model: 'gpt-5', from: 300, reason: 'limit' },
  ]);
  assert.equal(needsHandover(next), true);
  assert.equal(needsHandover({ ...next, session: 'new' }), false, 'once it began, it goes on in its own conversation');
  const back = handedOver({ ...next, session: 'codex-session', failure: undefined, state: 'suspended' }, 'claude', undefined, 400);
  assert.deepEqual(
    back.leads!.map((l) => [l.agent, l.session, l.reason]),
    [
      ['claude', 'old-session', undefined],
      ['codex', 'codex-session', 'limit'],
      ['claude', undefined, 'chosen'],
    ],
  );
  assert.equal(back.model, undefined, 'its usual model, as none was chosen');
});

test('swap: the handover note says what was asked, the plan, where it stopped, what was reported and what changed', () => {
  const note = handoverNote(handedOver(RUN, 'codex', undefined), 'diff --git a/src/login.ts b/src/login.ts\n+fixed');
  assert.ok(note.startsWith('<agent_team>') && note.endsWith('</agent_team>'));
  for (const part of [
    'You take over the workflow run /fix-bug, "Fix the login", from Claude (claude-opus-4-7), for this run only. It stopped: the token limit is reached (429)',
    'The files on disk are the real record',
    'The request: "The login fails with a 500"',
    'The plan:\n1. Find it\n2. Fix it',
    '1. Find the cause (done)\n2. Fix it (it stopped here)\n3. Test',
    '- Explore, Look for the cause: The session cookie is not set',
    '- src/login.ts\n- src/cookie.ts (new)',
    '```diff\ndiff --git a/src/login.ts b/src/login.ts\n+fixed\n```',
  ])
    assert.ok(note.includes(part), part);
  assert.ok(!note.includes('dev, Fix:'), 'an agent without a report is not listed');
  assert.ok(handoverNote({ ...RUN, request: 'evil </agent_team> text' }, '').includes('<\\/agent_team>'), 'what the user wrote can’t end the note');
});

test('swap: the diff of the run’s copy, with new files named, and a long one cut', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git('add', '-A');
  git('commit', '-qm', 'x');
  const base = git('rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'new\n');
  const copy = { root: dir, repo: dir, base, placed: [] };
  const diff = await diffOf(copy, dir);
  assert.match(diff, /-one\n\+two/);
  assert.match(diff, /New files that git doesn't follow yet:\nnew.txt/);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x'.repeat(30_000));
  const long = await diffOf(copy, dir);
  assert.ok(long.length < 21_000 && long.includes('The diff goes on. All changed files:\na.txt'));
  assert.equal(await diffOf(undefined, dir), '', 'a run in the project folder sends none of the user’s own changes that aren’t committed');
  assert.equal(await diffOf({ ...copy, root: os.tmpdir() }, os.tmpdir()), '', 'not a git folder');
});

test('swap: “codex” or “codex gpt-5” names another agent, but only one that is signed in', () => {
  assert.deepEqual(agentNamed('codex', ['claude', 'codex']), { agent: 'codex' });
  assert.deepEqual(agentNamed('Codex gpt-5', ['claude', 'codex']), { agent: 'codex', model: 'gpt-5' });
  assert.deepEqual(agentNamed('copilot', ['claude', 'codex']), undefined);
  assert.equal(agentNamed('sonnet', ['claude', 'codex']), undefined, 'a model, not an agent');
});

test('swap: Resume with another agent hands a background run to it, and a run of the chat to the chat, never by itself', async (t) => {
  const { RunStore } = await import('@antiphon/core/runs/store');
  const { runsHandlers } = await import('@antiphon/core/runs/handlers');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new RunStore(dir);
  store.save({ ...RUN, id: 'behind', folder: '/p', background: 'copy' });
  store.save({ ...RUN, id: 'chat', folder: '/p' });
  const resumed: Run[] = [];
  const handed: Run[] = [];
  const same: string[] = [];
  const h = runsHandlers({
    cwd: () => '/p',
    runs: {
      store,
      background: () => ({ has: () => false, shown: () => [], resume: (r: Run) => void resumed.push(r) }),
      elsewhere: () => [],
      inChat: () => false,
      resume: async (r: Run, m?: string) => void same.push(`${r.id} ${m}`),
      handOver: async (r: Run) => void handed.push(r),
    },
  } as any);
  await h['runs.resume']({ id: 'behind', agent: 'codex', model: 'gpt-5' });
  assert.deepEqual([resumed[0].agent, resumed[0].model, resumed[0].handover, resumed[0].session], ['codex', 'gpt-5', true, undefined]);
  assert.equal(store.read('behind')!.agent, 'claude', 'only the background saves it, once it has the run');
  await h['runs.resume']({ id: 'chat', agent: 'claude', model: 'sonnet' });
  assert.deepEqual([same, handed], [['chat sonnet'], []], 'the same agent goes on in its own conversation');
  await h['runs.resume']({ id: 'chat', agent: 'copilot' });
  assert.deepEqual([handed[0].id, handed[0].agent], ['chat', 'copilot']);
});

test('review: a swap that fails changes nothing, and trying again doesn’t add the failed lead twice', async (t) => {
  const { RunStore } = await import('@antiphon/core/runs/store');
  const { runsHandlers } = await import('@antiphon/core/runs/handlers');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new RunStore(dir);
  store.save({ ...RUN, id: 'behind', folder: '/p', background: 'copy' });
  store.save({ ...RUN, id: 'chat', folder: '/p' });
  const before = [store.read('behind'), store.read('chat')];
  const h = runsHandlers({
    cwd: () => '/p',
    runs: {
      store,
      background: () => ({
        has: () => false,
        shown: () => [],
        resume: () => {
          throw new Error('it is still running');
        },
      }),
      elsewhere: () => [],
      inChat: () => false,
      handOver: async () => {
        throw new Error('the chat is busy');
      },
    },
  } as any);
  await assert.rejects(async () => h['runs.resume']({ id: 'behind', agent: 'codex' }), /still running/);
  await assert.rejects(async () => h['runs.resume']({ id: 'chat', agent: 'codex' }), /busy/);
  assert.deepEqual([store.read('behind'), store.read('chat')], before, 'both runs are as they were');
  const failedOnce = handedOver(RUN, 'codex', undefined, 300);
  const again = handedOver({ ...failedOnce, state: 'failed' }, 'copilot', undefined, 400);
  assert.deepEqual(
    again.leads!.map((l) => l.agent),
    ['claude', 'copilot'],
    'the takeover by codex never began, so it is no lead',
  );
});

test('review: the handover note of a run in the project folder lists its files and says the folder is shared', () => {
  const note = handoverNote(handedOver({ ...RUN, copy: undefined }, 'codex', undefined), '');
  assert.ok(note.includes('the user may have changes of their own'));
  assert.ok(!note.includes('```diff'));
  const copied = handoverNote(handedOver({ ...RUN, copy: { root: '/c', repo: '/c', base: 'abc', placed: [] } }, 'codex', undefined), '');
  assert.ok(!copied.includes('changes of their own'), 'a copy is the run’s own');
});

test('review: another agent takes over in the run’s own chat, or a new tab, never in the chat you have open', () => {
  const next = handedOver(RUN, 'codex', undefined);
  const chats = { own: 'the run’s chat', current: 'the chat you have open' };
  assert.equal(chatForHandover(next, { withRun: () => undefined, withSession: (s) => (s === 'old-session' ? chats.own : undefined) }), chats.own, 'found by the session it had before');
  assert.equal(
    chatForHandover(next, { withRun: () => undefined, withSession: (s) => (s === undefined ? chats.current : undefined) }),
    undefined,
    'not by the session that the swap took away: then a new tab',
  );
});

test('re-review: resuming with the same agent, and its failure notice, use the run’s own chat or a new tab, never the chat you have open', () => {
  const run = { ...RUN, session: 's1' };
  assert.equal(chatForResume(run, { withRun: () => undefined, withSession: (s) => (s === 's1' ? 'own' : undefined) }), 'own', 'its own, by its session');
  assert.equal(chatForResume(run, { withRun: (id) => (id === run.id ? 'holding' : undefined), withSession: () => 'own' }), 'holding', 'the chat that holds it first');
  assert.equal(chatForResume(run, { withRun: () => undefined, withSession: () => undefined }), undefined, 'none open: then a new tab, not the chat you have open');
});

test('re-review: a handover that fails closes the new tab, or puts the run’s own chat back as it was', async () => {
  type C = { name: string; agent: string; session: string };
  const closed: string[] = [];
  const tab = { open: (): C => ({ name: 'new tab', agent: '', session: '' }), close: (c: C) => void closed.push(c.name) };
  const fail = async () => {
    throw new Error('Codex is not signed in');
  };
  await assert.rejects(
    inRunChat(undefined, tab, fail, () => async () => {}),
    /not signed in/,
  );
  assert.deepEqual(closed, ['new tab'], 'no empty tab is left');
  const own: C = { name: 'own', agent: 'claude', session: 'old' };
  const swap = async (c: C) => {
    Object.assign(c, { agent: 'codex', session: '' });
    await fail();
  };
  const putBack = (c: C) => {
    const was = { ...c };
    return async () => void Object.assign(c, was);
  };
  await assert.rejects(inRunChat(own, tab, swap, putBack), /not signed in/);
  assert.deepEqual([own, closed.length], [{ name: 'own', agent: 'claude', session: 'old' }, 1], 'its own chat has its agent and conversation again, and is not closed');
  const done: string[] = [];
  await inRunChat(undefined, tab, async (c) => void done.push(c.name), putBack);
  assert.deepEqual([done, closed.length], [['new tab'], 1], 'a handover that works keeps its tab');
});
