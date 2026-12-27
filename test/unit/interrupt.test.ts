import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Duplex } from '@antiphon/core/voice/duplex';
import { isEcho, isNod } from '@antiphon/core/voice/phrases';
import { Speaker } from '@antiphon/core/voice/speaker';
import { fakeConversation, tick } from '../helpers/conversation';

/** A conversation in which Claude is in the middle of an answer. */
function talking(o: { bargeIn?: boolean; micMode?: string } = {}) {
  const t = fakeConversation();
  const inside = t.conversation as any;
  inside.config = { ...inside.config, bargeIn: true, micMode: 'handsFree', ...o };
  inside.active = true;
  const did: string[] = [];
  let ended = () => {};
  Object.assign(inside.session, {
    busy: true,
    once: (_: string, f: () => void) => (ended = f),
    interrupt: async () => (did.push('interrupt'), (inside.session.busy = false), ended()),
  });
  const speaker = { speaking: true, words: 'I changed the parser, and then I ran all the tests.' };
  inside.speaker = { ...speaker, audible: false };
  for (const name of ['hold', 'release', 'cancel']) inside.speaker[name] = () => did.push(name);
  inside.speaker.enqueue = () => {};
  const { host } = inside.listener;
  return { ...t, inside, did, start: () => host.speechStarted(), nothing: () => host.nothingSaid(), hear: (text: string) => host.heard(text) };
}

test('talking over Claude silences it at once, and the words replace what it was doing', async () => {
  const c = talking();
  c.start();
  assert.deepEqual(c.did, ['hold']);
  await c.hear('No, use the other file.');
  assert.ok(c.did.includes('cancel') && c.did.includes('interrupt'));
  assert.deepEqual(
    c.sent.map((s) => s.text.split('\n').at(-1)),
    ['No, use the other file.'],
  );
});

test('Claude goes on after a noise, a nod or its own echo', async () => {
  for (const heard of [undefined, 'Mm-hmm.', 'and then I ran all the tests']) {
    const c = talking();
    c.start();
    if (heard) await c.hear(heard);
    else c.nothing();
    assert.deepEqual(c.did, ['hold', 'release'], heard);
    assert.equal(c.sent.length, 0);
  }
});

test('what is said while Claude works silently replaces that too; other ways to talk add to it', async () => {
  const quiet = talking();
  quiet.inside.speaker.speaking = false;
  quiet.start();
  await quiet.hear('Do something else.');
  assert.ok(quiet.did.includes('interrupt'));
  for (const c of [talking({ bargeIn: false }), talking({ micMode: 'tapToTalk' })]) {
    await c.hear('Also do this.');
    assert.ok(!c.did.includes('interrupt'));
    assert.equal(c.sent.length, 1);
  }
  const typed = talking();
  await typed.conversation.sendText('Also do this.');
  assert.ok(!typed.did.includes('interrupt'));
});

test("Claude reading a permission question aloud can't answer it", async () => {
  const c = talking();
  const reply = c.permission('/tmp/a.ts', { always: 'edits' });
  c.inside.speaker.words = 'Should I go ahead? You can also say "always allow".';
  c.start();
  c.inside.asks.recordingEnded();
  await c.hear('Always allow.');
  await tick();
  assert.equal(reply.answer, undefined);
  c.start();
  c.inside.asks.recordingEnded();
  await c.hear('Yes.');
  await tick();
  assert.equal(reply.answer, 'yes');
});

test('tells an echo from an answer', () => {
  const said = 'You can stop the server first, and then start it again.';
  assert.ok(isEcho('stop the server first', said, false));
  assert.ok(!isEcho('Stop.', said, false));
  assert.ok(!isEcho('No, first the other server please', said, false));
  assert.ok(isEcho('然后我运行测试', '好的，然后我运行测试。', false));
  assert.ok(isNod('Uh-huh.') && isNod('mhm') && !isNod('no') && !isNod('yeah'));
});

test('the speaker pauses, goes on, and says a sentence again if its sound was lost', async () => {
  const did: string[] = [];
  let finish: (ok: boolean) => void = () => {};
  const duplex = {
    ready: true,
    play: (file: string) => (did.push(file), new Promise<boolean>((r) => (finish = r))),
    pause: () => did.push('pause'),
    resume: () => did.push('resume'),
    stopPlaying: () => finish(true),
  };
  const speaker = new Speaker({ voice: '', rate: 190 }, duplex);
  const inside = speaker as any;
  inside.render = async (s: string) => s;
  inside.say = (s: string) => (did.push(`say ${s}`), { child: {}, done: Promise.resolve(true) });
  speaker.enqueue('one');
  speaker.enqueue('two');
  await tick();
  speaker.hold();
  speaker.release();
  finish(true);
  await tick();
  duplex.ready = false;
  finish(false);
  await tick();
  assert.deepEqual(did, ['one', 'pause', 'resume', 'two', 'say two']);
  assert.equal(speaker.speaking, false);

  // While the user talks, a new sentence waits.
  duplex.ready = true;
  speaker.hold();
  speaker.enqueue('three');
  await tick();
  assert.equal(did.length, 5);
  speaker.cancel();
  assert.equal(speaker.speaking, false);
});

test('the duplex talks to its helper, and notices when it stops', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplex-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const helper = path.join(dir, 'helper.js');
  fs.writeFileSync(
    helper,
    `
    const say = (e) => console.log(JSON.stringify(e));
    say({ event: 'ready' });
    require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
      const c = JSON.parse(l);
      if (c.cmd === 'record') { require('fs').writeFileSync(c.file, 'x'); say({ event: 'speech' }); say({ event: 'recorded', id: c.id, found: true }); }
      if (c.cmd === 'play') c.file === 'lost' ? process.exit(3) : say({ event: 'played', id: c.id });
    }).on('close', () => process.exit());
  `,
  );
  const duplex = new Duplex([process.execPath, helper]);
  t.after(() => duplex.dispose());
  let speech = 0;
  duplex.onSpeech = () => speech++;
  assert.equal(await duplex.start(), true);
  assert.equal(await duplex.play('a'), true);
  const file = await duplex.record({ silenceSeconds: 1 });
  assert.ok(file && fs.existsSync(file));
  assert.equal(speech, 1);
  const lost = duplex.play('lost');
  assert.equal(await lost, false);
  assert.equal(duplex.ready, false);
  assert.equal(await new Duplex(['/none']).start(), false);
});
