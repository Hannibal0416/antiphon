import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DeskLaptop, LaptopsView, Layout } from '@antiphon/shared/desk/messages';
import { openDesk, projectOf } from '../helpers/desk';

// What the window of the desktop app shows of the user's other laptops, with its built page.

const LAYOUTS: Layout[] = ['side', 'tabs', 'wall', 'read'];
const studio: DeskLaptop = { id: 'lap1', mac: 'Studio', state: 'here' };
const shop = (more = {}) =>
  projectOf('shop', {
    name: 'shop on Studio',
    laptop: { id: 'lap1', mac: 'Studio' },
    agents: [{ id: 'codex', name: 'Codex' }],
    chats: [{ id: 'chat1', title: 'Fix it', agent: 'codex', state: '', singer: 0 }],
    chat: 'chat1',
    ...more,
  });
const front = { project: 'shop', page: 'chat1' };
const view = (more: Partial<LaptopsView> = {}): LaptopsView => ({ mac: 'Air', door: { on: false, ready: false }, guests: [], peers: [], ...more });

test('laptops: one is added with its code, and says why it can’t be reached', () => {
  const d = openDesk();
  d.state({});
  d.hear({ type: 'menu', does: 'laptops' });
  assert.deepEqual(
    d.said().filter((c) => c.type === 'laptops'),
    [{ type: 'laptops', open: true }],
  );
  const dialog = d.$('dialog.laptopsDialog');
  assert.match(dialog.textContent, /Looking for your other Macs/);
  d.hear({ type: 'laptops', view: view({ problem: 'Tailscale is off.', solve: 'https://login.tailscale.com/x' }) });
  assert.match(dialog.textContent, /Tailscale is off\./);
  d.press('Open the page of Tailscale');
  assert.deepEqual(d.said(), [{ type: 'openLink', url: 'https://login.tailscale.com/x' }]);

  d.hear({
    type: 'laptops',
    view: view({
      peers: [
        { name: 'old.ts.net', mac: 'Old one', online: false },
        { name: 'studio.ts.net', mac: 'Studio', online: true },
      ],
    }),
  });
  assert.deepEqual(
    [...d.all('.laptopAdd option')].map((o) => o.textContent),
    ['Old one (off)', 'Studio'],
  );
  assert.equal(d.$('.laptopAdd select').value, 'studio.ts.net', 'the one that is there');
  const add = d.$('.laptopAdd button[type=submit]');
  assert.ok(add.disabled);
  d.type('.laptopAdd input', 'ABCDE-FGHJK-');
  assert.ok(add.disabled, 'a letter is missing');
  d.type('.laptopAdd input', 'abcde-fghjk-m');
  add.click();
  d.$('.laptopAdd').dispatchEvent(new d.window.Event('submit', { cancelable: true }));
  assert.deepEqual(d.said(), [{ type: 'addLaptop', name: 'studio.ts.net', code: 'abcde-fghjk-m' }], 'once');
  d.hear({ type: 'laptops', view: view({ peers: [{ name: 'studio.ts.net', mac: 'Studio', online: true }] }), failed: 'That code doesn’t count' });
  assert.equal(d.text('.laptopsDialog [role=alert]'), 'That code doesn’t count.');
  assert.ok(!add.disabled, 'it can be tried again');
  assert.equal(d.$('.laptopAdd input').value, 'abcde-fghjk-m');

  d.state({
    laptops: [
      { ...studio, state: 'away', why: 'Studio could not be reached' },
      { id: 'lap2', mac: 'Mini', state: 'old', why: 'Both need the same version', canUpdate: true },
    ],
  });
  assert.match(d.text('.laptopsDialog .laptops'), /StudioNot connectedStudio could not be reached\./);
  d.hear({ type: 'laptops', view: view({ peers: [] }) });
  assert.doesNotMatch(dialog.textContent, /no other Mac/, 'it is on the list already');
  d.press('Try now');
  d.press('Restart Antiphon there');
  d.press('Remove');
  assert.deepEqual(d.said(), [
    { type: 'reachLaptop', laptop: 'lap1' },
    { type: 'updateLaptop', laptop: 'lap2' },
    { type: 'removeLaptop', laptop: 'lap1' },
  ]);
  d.press('Close');
  assert.deepEqual(d.said(), [{ type: 'laptops', open: false }]);
  assert.equal(d.$('dialog.laptopsDialog'), null);
  assert.deepEqual(d.errors, []);
});

test('laptops: this one lets another in, shows a code, and who was here', () => {
  const d = openDesk();
  d.state({});
  d.hear({ type: 'menu', does: 'laptops' });
  d.hear({ type: 'laptops', view: view() });
  assert.match(d.text('.laptopDoor'), /can do here what you can: read your files, run any program/);
  d.said();
  d.$('.laptopDoor input').click();
  assert.deepEqual(d.said(), [{ type: 'letIn', on: true }]);
  d.hear({ type: 'laptops', view: view({ door: { on: true, ready: false } }) });
  assert.match(d.text('.laptopDoor'), /Getting ready/);
  d.hear({ type: 'laptops', view: view({ door: { on: true, ready: true } }) });
  d.press('Add a laptop');
  assert.deepEqual(d.said(), [{ type: 'laptopCode', show: true }]);
  d.hear({ type: 'laptops', view: view({ door: { on: true, ready: true, code: { code: 'ABCDEFGHJKM', until: Date.now() + 9.6 * 60_000 } } }) });
  assert.equal(d.text('.laptopCode'), 'ABCDE-FGHJK-M');
  assert.match(d.text('.laptopDoor'), /It counts once, for 10 more minutes/);
  const guests = [{ id: 'g1', name: 'Air', added: 1, seen: Date.now(), isHere: true, projects: ['shop', 'bar'] }];
  d.hear({ type: 'laptops', view: view({ door: { on: true, ready: true }, guests }) });
  assert.match(d.text('.laptopsDialog section:nth-of-type(2) .laptops'), /AirUses this Mac nowHas open: shop, bar/);
  assert.equal(d.$('.laptopCode'), null);
  d.press('Remove');
  assert.deepEqual(d.said(), [{ type: 'removeGuest', id: 'g1' }]);
  assert.deepEqual(d.errors, []);
});

test('laptops: a project on another one is chosen from what was open there, or by its path', () => {
  const d = openDesk();
  d.state({ laptops: [studio] });
  d.hear({ type: 'menu', does: 'openProject' });
  d.press('On Studio…');
  assert.deepEqual(d.said().slice(-2), [
    { type: 'loadPlaces', laptop: 'lap1' },
    { type: 'loadFolders', laptop: 'lap1', path: '' },
  ]);
  const place = (name: string) => ({ folder: `/Users/me/${name}`, name, path: `~/${name}` });
  d.hear({ type: 'places', laptop: 'other', failed: 'not for this dialog' });
  assert.match(d.text('.placesThere'), /Asking Studio…/);
  d.hear({ type: 'places', laptop: 'lap1', places: { recent: [place('shop'), place('bar')], open: [{ ...place('shop'), app: 'VS Code' }], projectsFolder: '~/w' } });
  assert.equal(d.text('.placesThere'), 'Open there nowshop~/shop, in VS CodeRecent projectsbar~/bar');
  d.hear({ type: 'folders', laptop: 'lap1', path: '', folders: ['~/shop', '~/bar'] });
  assert.deepEqual(
    [...d.all('#foldersThere option')].map((o) => o.value),
    ['~/shop/', '~/bar/'],
  );
  d.type('dialog input.mono', '~/s');
  d.hear({ type: 'folders', laptop: 'lap1', path: '~/', folders: ['~/late'] });
  assert.equal(d.all('#foldersThere option').length, 2, 'that answer is for what was typed before');
  d.$('dialog form').dispatchEvent(new d.window.Event('submit', { cancelable: true }));
  assert.deepEqual(d.said().at(-1), { type: 'openProject', laptop: 'lap1', folder: '~/s' });

  d.hear({ type: 'menu', does: 'openProject' });
  d.press('On Studio…');
  d.hear({ type: 'places', laptop: 'lap1', places: { recent: [place('bar')], open: [], projectsFolder: '~/w' } });
  d.press('bar');
  assert.deepEqual(d.said().at(-1), { type: 'openProject', laptop: 'lap1', folder: '/Users/me/bar' });
  assert.equal(d.$('dialog'), null);
  // Without any, the dialog of the Mac opens at once.
  d.state({ laptops: [] });
  d.hear({ type: 'menu', does: 'openProject' });
  assert.deepEqual(d.said().at(-1), { type: 'openProject' });
  assert.deepEqual(d.errors, []);
});

test('laptops: a new project can be made on another one, and the question about trust says where', () => {
  const d = openDesk();
  d.state({ laptops: [studio], agents: [{ id: 'claude', name: 'Claude' }] });
  d.press('New project');
  const where = [...d.all('dialog select')].find((s) => [...s.options].some((o: any) => o.textContent === 'Studio'));
  assert.ok(where, 'the choice of the laptop');
  where.value = 'lap1';
  where.dispatchEvent(new d.window.Event('change', { bubbles: true }));
  d.type('dialog input', 'fresh');
  d.$('dialog form').dispatchEvent(new d.window.Event('submit', { cancelable: true }));
  const made = d.said().at(-1) as { type: string; name: string; laptop?: string };
  assert.deepEqual([made.type, made.name, made.laptop], ['makeProject', 'fresh', 'lap1']);
  d.state({ laptops: [studio], trust: { folder: 'lap1:/w/shop', name: 'shop on Studio', path: '/w/shop', brings: ['1 hook'], mac: 'Studio' } });
  assert.match(d.text('dialog'), /agents that open it can run them on Studio\./);
});

test('laptops: a project on another one works in every layout, and while that one is away nobody types into nothing', () => {
  for (const layout of LAYOUTS) {
    const d = openDesk();
    const now = (project = {}, more = {}) => d.state({ projects: [shop(project)], front, layout, laptops: [studio], ...more });
    now();
    assert.match(d.document.body.textContent, /shop on Studio/, layout);
    const frame = () => d.$('iframe');
    assert.ok(frame(), layout);
    const before = frame();
    assert.ok(!before.inert && !d.$('.awayNote'), layout);
    now({ away: 'Studio could not be reached. It may be asleep.' });
    assert.match(d.text('.awayNote'), /Studio could not be reached\. It may be asleep\. What works there goes on\./, layout);
    assert.equal(frame(), before, `${layout}: the page is not loaded again`);
    assert.ok(frame().inert, layout);
    d.said();
    d.press('Try now');
    assert.deepEqual(d.said(), [{ type: 'reachLaptop', laptop: 'lap1' }], layout);
    now();
    assert.ok(!frame().inert && !d.$('.awayNote'), `${layout}: it is back`);
    // Another laptop uses this one.
    now({}, { usedBy: ['Mini'] });
    d.said();
    d.$('.usedBy').click();
    assert.ok(d.$('dialog.laptopsDialog'), `${layout}: who it is`);
    assert.equal(d.text('.usedBy'), 'Used from Mini', layout);
    assert.deepEqual(d.errors, [], layout);
  }
});

test('laptops: only what works there is offered for its files, and its own agents for a new chat', () => {
  const d = openDesk({ width: 1400 });
  d.state({ projects: [shop()], front, laptops: [studio], agents: [{ id: 'claude', name: 'Claude' }] });
  d.hear({ type: 'menu', does: 'files' });
  d.hear({ type: 'files', project: 'shop', files: { names: ['index.html', 'a.ts'], more: false } });
  const row = d.all('.fileList .row').find((r) => r.textContent.includes('index.html'));
  (row.querySelector('button') ?? row).click();
  d.hear({ type: 'file', project: 'shop', file: { file: 'index.html', kind: 'text', text: '<p>hi</p>' } });
  assert.match(d.text('.beside'), /<p>hi<\/p>/, 'its code');
  assert.deepEqual(
    d.said().filter((c) => c.type === 'openView'),
    [],
  );
  const pane = d.$('.beside');
  assert.ok(pane, 'the files');
  assert.ok(![...pane.querySelectorAll('button')].some((b: any) => /editor/i.test(b.getAttribute('aria-label') ?? '')), 'no editor of this laptop gets there');
  assert.deepEqual(d.errors, []);
});

test('laptops: a page from a server on another one is next to its chat, and never in the browser of this one', () => {
  for (const layout of LAYOUTS) {
    const d = openDesk({ width: 1400 });
    d.state({ projects: [shop()], front, layout, laptops: [studio] });
    d.hear({ type: 'menu', does: 'page' });
    assert.match(d.text('.page .fileNone'), /Start the server of your project on Studio/, layout);
    assert.doesNotMatch(d.text('.page'), /HTML file/, `${layout}: those are on that laptop`);
    const goTo = (typed: string) => {
      d.$('.pageAddress input').focus();
      d.type('.pageAddress input', typed);
      d.$('.pageAddress').dispatchEvent(new d.window.Event('submit', { cancelable: true }));
    };
    const pages = () => d.said().flatMap((c) => (c.type === 'openPage' ? [c.url] : []));
    d.said();
    for (const other of ['example.com', 'file:///w/deck.html', '/w/deck.html']) {
      goTo(other);
      assert.match(d.text('.page .fileNone'), /Only pages from a server on Studio open here/, `${layout}: ${other}`);
    }
    assert.deepEqual(pages(), [], layout);
    goTo('3000');
    assert.deepEqual(pages(), ['http://localhost:3000/'], layout);
    d.$('.page [aria-label="More"]').click();
    const menu = d.$('.menu').textContent;
    assert.ok(menu.includes('Developer tools') && !menu.includes('Open in the browser'), `${layout}: ${menu}`);
    assert.deepEqual(d.errors, [], layout);
  }
});

test('laptops: a link to a server on another one opens next to the chat, and any other in the browser', () => {
  const d = openDesk({ width: 1400 });
  const local = projectOf('bar', { chats: [{ id: 'chat2', title: 'Here', agent: 'claude', state: '', singer: 0 }] });
  d.state({ projects: [shop(), local], front, laptops: [studio] });
  let last = '';
  const press = (openLink: string, from = 0) => {
    d.said();
    d.window.dispatchEvent(new d.window.MessageEvent('message', { data: { openLink }, source: d.all('iframe')[from].contentWindow }));
    return d.said().flatMap((c) => (c.type === 'openLink' ? [`openLink ${c.url}`] : c.type === 'openPage' ? ((last = c.view), [`openPage ${c.project} ${c.url}`]) : []));
  };
  assert.deepEqual(press('https://example.com/'), ['openLink https://example.com/']);
  assert.deepEqual(press('http://localhost:3000/cart'), ['openPage shop http://localhost:3000/cart']);
  assert.ok(d.$('.beside:not([hidden]) .page:not([hidden])'), 'it is seen');
  assert.deepEqual(press('http://0.0.0.0:3000/cart'), [], 'it is open already');
  assert.deepEqual(press('http://localhost:4000/'), ['openPage shop http://localhost:4000/']);
  assert.equal(d.all('.pageTab').length, 2);
  // After its server was started, the same link shows it.
  d.hear({ type: 'view', view: last, says: 'fails', why: 'nothing answers there.' });
  assert.match(d.text('.page .fileNone'), /nothing answers there/);
  assert.deepEqual(press('http://localhost:4000/'), ['openPage shop http://localhost:4000/']);
  assert.deepEqual(press('http://localhost:4000/'), [], 'and now it is on its way');
  // What an agent there opens by itself.
  d.said();
  d.hear({ type: 'showPage', project: 'shop', url: 'http://localhost:5000/' });
  d.hear({ type: 'showPage', project: 'gone', url: 'http://localhost:5000/' });
  assert.deepEqual(
    d.said().flatMap((c) => (c.type === 'openPage' ? [c.url] : [])),
    ['http://localhost:5000/'],
  );
  // On this laptop, the browser gets there.
  d.state({ projects: [shop(), local], front: { project: 'bar', page: 'chat2' }, laptops: [studio] });
  assert.deepEqual(press('http://localhost:3000/cart', 1), ['openLink http://localhost:3000/cart']);
  assert.deepEqual(d.errors, []);
});

test('laptops: a page or the files of another one in a window of its own', () => {
  const d = openDesk({ script: 'own' });
  d.hear({ type: 'own', own: { id: 'w1', kind: 'page', project: 'shop', url: 'http://localhost:3000/' } } as never);
  d.state({ projects: [shop()], laptops: [studio] });
  d.$('.page [aria-label="More"]').click();
  assert.ok(!d.$('.menu').textContent.includes('Open in the browser'));
  const f = openDesk({ script: 'own' });
  f.hear({ type: 'own', own: { id: 'w2', kind: 'files', project: 'shop', file: 'a.md' } } as never);
  f.state({ projects: [shop()], laptops: [studio] });
  f.hear({ type: 'file', project: 'shop', file: { file: 'a.md', kind: 'text', text: '[one](http://localhost:3000/a) [two](https://example.com/)' } });
  f.said();
  for (const a of f.all('.beside a')) a.click();
  assert.deepEqual(f.said(), [
    { type: 'openOwn', project: 'shop', shows: { kind: 'page', url: 'http://localhost:3000/a' } },
    { type: 'openLink', url: 'https://example.com/' },
  ]);
  assert.deepEqual([...d.errors, ...f.errors], []);
});

test('laptops: in a window of its own, while the laptop of its project is away, it says so and takes nothing', () => {
  const d = openDesk({ script: 'own' });
  d.hear({ type: 'own', own: { id: 'w1', kind: 'files', project: 'shop' } } as never);
  d.state({ projects: [shop()], laptops: [studio] });
  assert.equal(d.$('.awayNote'), null);
  d.state({ projects: [shop({ away: 'Studio is asleep' })], laptops: [studio] });
  assert.match(d.text('.awayNote'), /Studio is asleep\. What works there goes on\./);
  assert.ok([...d.document.body.children].filter((e: any) => !e.classList.contains('awayNote')).every((e: any) => e.inert));
  assert.ok(!d.$('.awayNote').inert, 'its button works');
  d.state({ projects: [shop()], laptops: [studio] });
  assert.ok(!d.$('.awayNote') && [...d.document.body.children].every((e: any) => !e.inert));
  assert.deepEqual(d.errors, []);
});
