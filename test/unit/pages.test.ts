import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HubContext } from '@antiphon/core/hub/context';
import { HubPage } from '@antiphon/core/hub/hubPage';
import { ChatPage, type PageView } from '@antiphon/core/panel/page';
import type { HubEvent } from '@antiphon/shared/hub/messages';
import type { PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';
import { otherApp, press } from '../helpers/app';
import { tick } from '../helpers/conversation';

class Page extends ChatPage {
  visible = false;
  show() {}
  /** Opens it in one more place. */
  view() {
    const got: PanelEvent[] = [];
    const view: PageView = { post: (e) => void got.push(e) };
    const say = this.opened(view);
    return { got, say, types: () => got.splice(0).map((e) => ('text' in e ? e.text : e.type)), close: () => this.closedView(view) };
  }
}

const page = () => {
  const received: PanelCommand['type'][] = [];
  return { received, page: new Page({ receive: (c) => void received.push(c.type), front() {}, changed() {}, closed() {} }) };
};
const info = (text: string): PanelEvent => ({ type: 'info', text });

test('a chat can be open in several places, and each gets everything once', () => {
  const { page: p, received } = page();
  p.post(info('before'));
  const one = p.view();
  p.post(info('while it loads'));
  p.post({ type: 'setInput', text: 'typed for you' });
  one.say({ type: 'ready' });
  p.post(info('after'));
  assert.deepEqual(one.types(), ['typed for you', 'before', 'while it loads', 'after']);

  // A second one joins later, also in the middle of the output of a command.
  p.post({ type: 'toolOutput', id: 't', text: 'half', done: undefined, truncated: false, background: false });
  const two = p.view();
  two.say({ type: 'ready' });
  assert.deepEqual(two.types(), ['before', 'while it loads', 'after']);
  p.post(info('both'));
  assert.deepEqual([one.types(), two.types()], [['half', 'both'], ['both']]);

  two.say({ type: 'interrupt' });
  assert.deepEqual(received, ['ready', 'ready', 'interrupt'], 'what is pressed in either counts');
  two.close();
  two.say({ type: 'interrupt' });
  p.post(info('one'));
  assert.deepEqual([one.types(), two.types(), received.length], [['one'], [], 3], 'one that is closed says and gets nothing');
});

test('only the latest state is kept, and clearing forgets what was said', () => {
  const { page: p } = page();
  p.post({ type: 'changes', count: 1 });
  p.post(info('old'));
  p.post({ type: 'clear' });
  p.post({ type: 'changes', count: 2 });
  p.post(info('new'));
  const one = p.view();
  one.say({ type: 'ready' });
  assert.deepEqual(one.got, [info('new'), { type: 'changes', count: 2 }]);
});

test('a page gets no more than the last 2000 things', () => {
  const { page: p } = page();
  for (let i = 0; i < 2100; i++) p.post(info(String(i)));
  const one = p.view();
  one.say({ type: 'ready' });
  assert.deepEqual([one.got.length, one.got[0]], [2000, info('100')]);
});

function hub() {
  const it = new HubPage({ cwd: () => '/p', configDir: () => '/c', onReply() {}, foldMenu() {}, runs: {} } as unknown as HubContext);
  const view = () => {
    const got: HubEvent[] = [];
    const v = { post: (e: HubEvent) => void got.push(e) };
    return { got, say: it.opened(v), close: () => it.closed(v) };
  };
  return { it, view };
}

test('the settings page goes to the tab it was opened for, in every place', () => {
  const { it, view } = hub();
  it.go('runs');
  const one = view();
  it.go('board');
  assert.deepEqual(one.got, [], 'it is still loading');
  one.say({ type: 'ready' });
  assert.deepEqual(one.got.splice(0), [{ type: 'show', tab: 'board' }]);
  const two = view();
  two.say({ type: 'ready' });
  it.changed('runs');
  assert.deepEqual([one.got, two.got.slice(1)], [[{ type: 'changed', topic: 'runs' }], [{ type: 'changed', topic: 'runs' }]]);
});

test('an answer goes to the place that asked, and none to one that was closed meanwhile', async (t) => {
  const app = otherApp(t);
  const { view } = hub();
  const [one, two] = [view(), view()];
  for (const v of [one, two]) v.say({ type: 'ready' });
  one.got.length = two.got.length = 0;
  app.answers = [press('Delete'), () => undefined];
  const confirm = { message: 'Really?', detail: 'It is gone.', action: 'Delete' };
  one.say({ type: 'call', id: 1, name: 'hub.confirm', args: [confirm] } as never);
  await tick();
  assert.deepEqual([one.got.splice(0), two.got], [[{ type: 'result', id: 1, value: true }], []]);
  assert.deepEqual(app.asked, [{ kind: 'ask', tone: 'warning', text: 'Really?', detail: 'It is gone.', actions: ['Delete'] }]);
  one.say({ type: 'call', id: 2, name: 'hub.confirm', args: [confirm] } as never);
  one.close();
  await tick();
  assert.deepEqual(one.got, []);
  two.say({ type: 'call', id: 3, name: 'toString', args: [] } as never);
  two.say({ type: 'call', id: 4, name: 'hub.openUrl', args: [{ url: 'file:///etc/hosts' }] } as never);
  await tick();
  assert.deepEqual(two.got, [
    { type: 'result', id: 3, error: 'unknown request toString' },
    { type: 'result', id: 4, error: 'only https links can be opened' },
  ]);
});
