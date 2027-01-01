import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { SavedWorkflow } from '@antiphon/shared/workflows/api';
import { withRuns } from '../helpers/phoneRuns';
import { openPhone } from '../helpers/phoneWindow';

// What only a real browser can tell about the runs on the phone: how much of something can be seen.

// The page comes from the desktop app, as built or as packaged: a desktop run has no build of the extension.
const APP = process.env.ANTIPHON_APP ? path.join(process.env.ANTIPHON_APP, 'Contents/Resources/app') : 'dist/desktop';
const PICTURES = process.env.PICTURES;

/** The phone's page at the size of an iPhone, or as wide as said, added to a real window, with the list shown. */
async function iphone(t: TestContext, w: Awaited<ReturnType<typeof withRuns>>, width?: number, shows = `$('.run')`) {
  const { code } = await w.add();
  const phone = await openPhone(w.dir, w.p.port, { width, height: 844, hash: `#${code}` });
  t.after(() => phone.close());
  await phone.until('install', `byText('Use it in Safari')`);
  await phone.press('Use it in Safari');
  await phone.until('list', shows);
  return phone;
}

test('phone runs: all of the command of a run is in sight before one can allow it, as in a chat', async (t) => {
  const w = await withRuns(t, APP);
  const command = Array.from({ length: 40 }, (_, i) => `echo line-${i}`).join(' &&\n') + ' && rm -rf ./build';
  await w.start({ tool: { toolCallId: 'p1', title: command, kind: 'execute', rawInput: { command } } });
  const phone = await iphone(t, w);
  await phone.run(`$('.run').click()`);
  await phone.until('the request', `$('.runPage .askDetail')`);
  const box = await phone.run(`const d = $('.runPage .askDetail'); return { shown: d.clientHeight, all: d.scrollHeight }`);
  assert.ok(box.all <= box.shown + 1, `the command is in a box of its own that shows ${box.shown} of its ${box.all} px`);
});

test('phone runs: the long name of a run and its workflow is wrapped inside its row, not cut off', async (t) => {
  const w = await withRuns(t, APP);
  const title = 'Fix the total of the checkout when a coupon and a gift card are used together in another currency than that of the shop';
  const long = 'rebuild-the-whole-checkout-flow-and-verify-it-end-to-end';
  const { workflows } = (await w.hub.ask('workflows.list')) as { workflows: SavedWorkflow[] };
  const look = workflows.find((x) => x.name === 'look')!;
  const steps = look.steps.map((s) => ({ ...s, title: `${s.title}, the cart and the coupons together with every edge case that there is` }));
  await w.hub.ask('workflows.save', { source: 'project', workflow: { name: long, description: look.description, track: look.track, lead: look.lead, steps } });
  await w.hub.ask('runs.start', { workflow: long, request: `${title}\n[{"until":${JSON.stringify(w.hold().until)}}]`, where: 'project' });
  const phone = await iphone(t, w);
  // Where each line of its text begins and ends, against the rounded corners of the row.
  const outside = await phone.run(`const row = $('.run'); const box = row.getBoundingClientRect();
    const radius = Math.min(parseFloat(getComputedStyle(row).borderTopLeftRadius), box.width / 2, box.height / 2);
    const within = (x, y) => { const dx = Math.max(box.left + radius - x, x - (box.right - radius), 0); const dy = Math.max(box.top + radius - y, y - (box.bottom - radius), 0); return Math.hypot(dx, dy) <= radius; };
    const lines = [...row.querySelectorAll('.rowText > *')].flatMap((e) => { const range = document.createRange(); range.selectNodeContents(e); return [...range.getClientRects()]; });
    return lines.filter((r) => ![[r.left, r.top], [r.left, r.bottom], [r.right, r.top], [r.right, r.bottom]].every(([x, y]) => within(x, y))).length;`);
  assert.equal(outside, 0, 'lines of text that cross the edge of their row');
});

test('phone runs: the whole of a long title can be read on the page of its run', async (t) => {
  const w = await withRuns(t, APP);
  const request = `Fix the total of the checkout when a coupon and a gift card are used together\n[{"until":${JSON.stringify(w.hold().until)}}]`;
  await w.hub.ask('runs.start', { workflow: 'look', request, where: 'project' });
  const phone = await iphone(t, w);
  const title = await phone.run<string>(`return $('.run strong').textContent`);
  await phone.run(`$('.run').click()`);
  await phone.until('the page of the run', `$('.runPage .steps')`);
  // The places that have all of it, and show all of what they have.
  const whole = await phone.run(`return [...document.querySelectorAll('main.chat *')].filter((e) => {
    const r = e.getBoundingClientRect();
    return e.textContent === ${JSON.stringify(title)} && r.height > 0 && r.left >= 0 && r.right <= innerWidth && e.scrollWidth <= e.clientWidth;
  }).length;`);
  assert.ok(whole > 0, `nowhere on the page can all of “${title}” be read`);
  const top = await phone.run(`const back = $('.back').getBoundingClientRect(); return { back: back.left >= 0 && back.width > 0, high: $('.chat .top').offsetHeight }`);
  assert.ok(top.back, 'the button that goes back is in sight');
  assert.ok(top.high < 120, `the header takes ${top.high} px`);
});

test('phone runs: on an iPad, the row of the open run can be read, in light and in dark', async (t) => {
  const w = await withRuns(t, APP);
  await w.start({ until: w.hold().until });
  const phone = await iphone(t, w, 820);
  await phone.run(`$('.run').click()`);
  await phone.until('the run next to the list', `$('.run[aria-current]') && $('.runPage .steps')`);
  for (const scheme of ['light', 'dark'] as const) {
    await phone.scheme(scheme);
    // How much each line stands out from its row, as WCAG counts it: 4.5 is the least for text of this size.
    const lines = await phone.run<number[]>(`const light = (color) => color.match(/[\\d.]+/g).slice(0, 3)
        .map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const row = $('.run[aria-current]'); const back = light(getComputedStyle(row).backgroundColor);
      return [...row.querySelectorAll('.rowText > *')].map((e) => { const text = light(getComputedStyle(e).color); return (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05); });`);
    if (PICTURES) {
      fs.mkdirSync(PICTURES, { recursive: true });
      await phone.picture(path.join(PICTURES, `phone-ipad-run-${scheme}.png`));
    }
    assert.ok(lines.length && lines.every((c) => c >= 4.5), `in ${scheme}, the lines of the row have a contrast of ${lines.map((c) => c.toFixed(2)).join(', ')}`);
  }
});

/** The pictures of the page as it is now, in light and in dark, if they are wanted. */
async function pictures(phone: Awaited<ReturnType<typeof iphone>>, name: string) {
  if (!PICTURES) return;
  fs.mkdirSync(PICTURES, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await phone.scheme(scheme);
    await phone.picture(path.join(PICTURES, `phone-${name}-${scheme}.png`));
  }
}

const button = (name: string) => `[...document.querySelectorAll('.runPage button')].find((b) => b.textContent === '${name}')`;
const COLOR = {
  message: 'Which color?',
  requestedSchema: { properties: { q: { type: 'string', title: 'Which color?', oneOf: [{ const: 'Red' }, { const: 'Blue' }] }, q_other: { type: 'string', title: 'Other' } } },
};
const command = (text: string) => ({ tool: { toolCallId: 'p1', title: text, kind: 'execute', rawInput: { command: text } } });

for (const [size, width] of [
  ['phone', 390],
  ['ipad', 820],
] as const)
  test(`phone runs: at ${size} size, one can scroll to Allow and Deny of a very long command, and press them`, async (t) => {
    const w = await withRuns(t, APP);
    const long = Array.from({ length: 60 }, (_, i) => `echo line-${i}`).join(' &&\n') + ` && rm -rf ./${'x'.repeat(300)}`;
    await w.start(command(long), { until: w.hold().until });
    const phone = await iphone(t, w, width);
    for (const d of (await w.view()).devices) await w.hub.ask('phone.allow', { id: d.id, on: true });
    await phone.run(`$('.run').click()`);
    await phone.until('the request with Allow', `$('.runPage .askDetail') && ${button('Allow')}`);
    await pictures(phone, `long-command-top-${size}`);
    // As a finger does it: only what can be scrolled is scrolled.
    const reached = await phone.run(`const all = [${button('Allow')}, ${button('Deny')}];
      let box = all[0].parentElement;
      while (box && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
      box ??= document.scrollingElement;
      box.scrollTop = 0; const before = all[0].getBoundingClientRect().top;
      return all.map((b) => { box.scrollTop = 0; box.scrollTop = b.getBoundingClientRect().top - innerHeight / 2; const r = b.getBoundingClientRect();
        return before > innerHeight && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b; });`);
    assert.deepEqual(reached, [true, true], 'Allow and Deny are below the command, and can be scrolled to');
    assert.equal(await phone.run(`return document.documentElement.scrollWidth <= innerWidth`), true, 'nothing goes off to the side');
    await pictures(phone, `long-command-end-${size}`);
    await phone.run(`${button('Allow')}.click()`);
    await phone.until('it is answered', `!${button('Allow')}`);
    assert.deepEqual(phone.wrong, []);
  });

for (const [size, width] of [
  ['phone', 390],
  ['ipad', 820],
] as const)
  test(`phone runs: at ${size} size, long names of a run, its steps and its agents wrap and stay on the screen`, async (t) => {
    const w = await withRuns(t, APP);
    const word = 'Supercalifragilisticexpialidocious_'.repeat(4);
    const long = 'rebuild-the-whole-checkout-flow-and-verify-it-end-to-end';
    const { workflows } = (await w.hub.ask('workflows.list')) as { workflows: SavedWorkflow[] };
    const look = workflows.find((x) => x.name === 'look')!;
    const steps = look.steps.map((s, i) => ({ ...s, title: i === 1 ? word : `${s.title}, the cart and the coupons together with every edge case that there is` }));
    await w.hub.ask('workflows.save', { source: 'project', workflow: { name: long, description: look.description, track: look.track, lead: look.lead, steps } });
    const title = `Step 1: ${word}`;
    const agent = { update: { sessionUpdate: 'tool_call', toolCallId: 'a1', title, kind: 'other', status: 'pending', rawInput: { description: title, agent_type: 'general-purpose', prompt: title } } };
    await w.hub.ask('runs.start', { workflow: long, request: `${word}\n${JSON.stringify([agent, { until: w.hold().until }])}`, where: 'project' });
    const phone = await iphone(t, w, width);
    await pictures(phone, `long-names-list-${size}`);
    await phone.run(`$('.run').click()`);
    await phone.until('the agent', `$('.runPage .agents li')`);
    // Every line of text, against the box that it is in.
    const outside = await phone.run<string[]>(`return [...document.querySelectorAll('.run .rowText > *, .runPage h2, .runPage .info > p, .runPage li > *')].flatMap((e) => {
      const box = (e.closest('.run, li, .info, .top') ?? e).getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(e);
      const cuts = getComputedStyle(e).textOverflow === 'ellipsis';
      return !cuts && [...range.getClientRects()].some((r) => r.left < box.left - 1 || r.right > Math.min(box.right, innerWidth) + 1) ? [e.tagName + '.' + e.className + ' in ' + box.width + 'px of ' + e.closest('.run, .runPage, .top, .side, li')?.className + ': ' + e.textContent.slice(0, 40) + ' ' + JSON.stringify([box.left, box.right, ...[...range.getClientRects()].map((r) => r.right)])] : [];
    });`);
    await pictures(phone, `long-names-page-${size}`);
    assert.deepEqual(outside, [], 'text that crosses the edge of what it is in');
    assert.equal(await phone.run(`return [...document.querySelectorAll('.runPage, main.chat, .side')].every((e) => e.scrollWidth <= e.clientWidth + 1)`), true, 'nothing scrolls sideways');
  });

test('phone runs: in the real page, a run that is new, waits, stopped or is finished is in the list within 2 seconds', async (t) => {
  const w = await withRuns(t, APP);
  const phone = await iphone(t, w, undefined, `byText('Alert me here')`);
  const took: Record<string, number> = {};
  const timed = async (what: string, act: () => unknown, like: string) => {
    const from = Date.now();
    await act();
    await phone.until(what, like);
    took[what] = Date.now() - from;
  };
  const heading = (text: string) => `[...document.querySelectorAll('summary')].some((s) => s.textContent.startsWith('${text}'))`;
  const [ask, end] = [w.hold('ask'), w.hold('end')];
  // A run is finished once an agent has done each of its steps.
  const allSteps = [1, 2, 3].flatMap((n) => [
    {
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: `a${n}`,
        title: `Step ${n}`,
        kind: 'other',
        status: 'pending',
        rawInput: { description: `Step ${n}`, agent_type: 'general-purpose', prompt: 'do it' },
      },
    },
    { update: { sessionUpdate: 'tool_call_update', toolCallId: `a${n}`, status: 'completed', rawOutput: { content: 'Done' } } },
  ]);
  await timed('new', () => w.start({ until: ask.until }, { form: COLOR }, { until: end.until }, ...allSteps), heading('Running workflows (1)'));
  await timed('waits', () => ask.go(), `$('summary [aria-label="Waits for you"]')`);
  const [run] = (await w.runs()) as { id: string; talk?: { ask?: { id: number } } }[];
  await timed('answered', () => w.hub.ask('runs.answer', { id: run.id, ask: run.talk!.ask!.id, answer: 'Red' }), `!$('summary [aria-label="Waits for you"]')`);
  await timed('finished', () => end.go(), `!$('.run')`);
  await timed('a second', () => w.start({ until: w.hold('never').until }), heading('Running workflows (1)'));
  const second = ((await w.runs()) as { id: string; state: string }[]).find((r) => r.state === 'working')!;
  await timed('stopped', () => w.hub.ask('runs.end', { id: second.id, how: 'suspended' }), heading('Stopped workflows (1)'));
  t.diagnostic(`milliseconds until the list showed it: ${JSON.stringify(took)}`);
  // Two seconds is what was agreed, and a little is for the machine.
  assert.deepEqual(
    Object.entries(took).filter(([, ms]) => ms > 2500),
    [],
  );
});

test('phone runs: without a connection nothing on the page of a run can be pressed, and all is back with it', async (t) => {
  const w = await withRuns(t, APP);
  await w.start({ form: COLOR }, { until: w.hold().until });
  const phone = await iphone(t, w);
  await phone.run(`$('.run').click()`);
  await phone.until('the question', `$('.runPage fieldset button') && ${button('Stop')}`);
  const usable = () =>
    phone.run(
      `return { box: !!$('.runPage form')?.getClientRects().length, buttons: [...document.querySelectorAll('.runPage button, .runPage input, .runPage textarea')].filter((b) => b.getClientRects().length && !b.matches(':disabled')).map((b) => b.textContent || b.type) }`,
    );
  const before = await usable();
  phone.line.cut(true);
  await phone.until('it says so', `document.body.innerText.includes('Your Mac isn’t there now')`);
  await pictures(phone, 'run-no-connection');
  assert.deepEqual(await usable(), { box: false, buttons: [] });
  phone.line.cut(false);
  // The stream says nothing until the Mac next says that it is there, every 15 seconds, so give it twice as long.
  await phone
    .until('the line is back', `!document.body.innerText.includes('Your Mac isn’t there now') && ${button('Stop')}`)
    .catch(() => phone.until('the line is back', `!document.body.innerText.includes('Your Mac isn’t there now') && ${button('Stop')}`));
  await phone.until('the box too', `$('.runPage form').getClientRects().length`);
  assert.deepEqual(await usable(), before);
  await pictures(phone, 'run-asks');
});

test('phone runs: in the real page, "That was answered already." stays when the next question is there', async (t) => {
  const w = await withRuns(t, APP);
  await w.start({ form: COLOR }, { form: COLOR }, { until: w.hold().until });
  const phone = await iphone(t, w);
  await phone.run(`$('.run').click()`);
  const blue = `[...document.querySelectorAll('.runPage .ask button')].find((b) => b.textContent.includes('Blue'))`;
  await phone.until('the question', blue);
  const [run] = (await w.runs()) as { id: string; talk?: { ask?: { id: number } } }[];
  // The answer of the phone is slow on the way, and the Mac answers in between.
  phone.line.slow('/api/do', 2000);
  await phone.run(`window.old = ${blue}; window.old.click()`);
  await w.hub.ask('runs.answer', { id: run.id, ask: run.talk!.ask!.id, answer: 'Red' });
  await phone.until('the next question', `${blue} && ${blue} !== window.old`);
  await phone.until('the refusal', `$('.runPage .said').textContent === 'That was answered already.'`);
  await new Promise((r) => setTimeout(r, 1500));
  await pictures(phone, 'run-answered-already');
  assert.equal(await phone.run(`const s = $('.runPage .said'); return s.textContent + '|' + !!s.getClientRects().length`), 'That was answered already.|true');
  assert.ok(await phone.run(`const r = $('.runPage .said').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight`), 'it is in sight');
});

test('phone runs: in the real page, what the user folded and unfolded is so after the page is loaded again', async (t) => {
  const w = await withRuns(t, APP);
  await w.start({ until: w.hold().until });
  const stopped = await w.start({ until: w.hold('never').until });
  await w.hub.ask('runs.end', { id: stopped.id, how: 'suspended' });
  const phone = await iphone(t, w);
  const heads = `[...document.querySelectorAll('details.runs')].map((d) => d.querySelector('summary').textContent + (d.open ? ' open' : ' folded'))`;
  await phone.until('both headings', `${heads}.length === 2`);
  assert.deepEqual(await phone.run(`return ${heads}`), ['Running workflows (1) open', 'Stopped workflows (1) folded']);
  for (const i of [0, 1]) await phone.run(`document.querySelectorAll('details.runs summary')[${i}].click()`);
  const turned = ['Running workflows (1) folded', 'Stopped workflows (1) open'];
  await phone.until('both turned', `${heads}.join() === ${JSON.stringify(turned.join())}`);
  // It may be gone before it can answer.
  await phone.run(`window.before = true; location.reload()`).catch(() => {});
  await phone.until('loaded again', `!window.before && ${heads}.length === 2`);
  assert.deepEqual(await phone.run(`return ${heads}`), turned);
  assert.deepEqual(phone.wrong, []);
});
