import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { PermissionRequest } from '@antiphon/core/agents/common/agent';
import { agents } from '@antiphon/core/agents/index';
import { BrowserUse } from '@antiphon/core/browser/browserTools';
import { Playwright, setPlaywright } from '@antiphon/core/browser/playwright';
import { Conversation } from '@antiphon/core/conversation';
import { otherApp } from '../helpers/app';
import { INSTALLED, talkTo, until } from '../helpers/programs';
import { claudeIsInstalled, standInClaude } from '../helpers/standInClaude';

/** This computer by an address that isn't one of its names for itself, so it counts as a website. */
const AWAY = Object.values(os.networkInterfaces())
  .flat()
  .find((i) => i?.family === 'IPv4' && !i.internal)?.address;

/** A small website, and what it was asked for. */
async function site(t: TestContext) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.headers.host!.split(':')[0]}${req.url}`);
    if (req.url === '/bounce') return res.writeHead(302, { location: `${away}/back` }).end();
    if (req.url === '/sly') return res.writeHead(302, { location: `${away}/secret` }).end();
    res.setHeader('content-type', 'text/html');
    if (req.url === '/back') return res.end(`<title>secret</title><script>setTimeout(() => (location.href = 'http://localhost:${port}/'), 530)</script>`);
    if (req.url !== '/') return res.end(`<title>${req.url}</title><h1>This is ${req.url}</h1>`);
    res.end(`<title>Shop</title><h1>The sea \u2028 waves</h1>
      <label>Name <input id=name></label><button onclick="document.querySelector('h1').textContent = 'Hello ' + document.querySelector('#name').value">Greet</button>
      <a href="${away}/link">Out</a><a target=_blank href="${away}/popup">Popup</a><a href="/sly">Sly</a><a href="/bounce">Bounce</a>
      <form method=post action="${away}/form"><button>Order</button></form>
      <button onclick="alert('Careful')">Alert</button>`);
  });
  await new Promise<void>((r) => server.listen(0, '0.0.0.0', r));
  const { port } = server.address() as AddressInfo;
  const away = `http://${AWAY}:${port}`;
  t.after(() => (server.closeAllConnections(), server.close()));
  return { hits, away, home: `http://localhost:${port}/`, outside: () => hits.filter((h) => h.includes(AWAY!)) };
}

/** Without a window, so that nothing gets in the way of who works at this computer. */
function setUp(t: TestContext) {
  const app = otherApp(t, {}, { browserWindow: false });
  Object.assign(app.host, { root: path.resolve('dist/vscode') });
  app.kept.set('browser.starts', 'yes');
  t.after(() => setPlaywright());
  return app;
}

test('the real browser: the page, its fields, and no way out without the user', { skip: !AWAY }, async (t) => {
  setUp(t);
  const { home, away, outside } = await site(t);
  const browser = new Playwright();
  t.after(() => browser.close());
  const asked: PermissionRequest[] = [];
  const shown: string[] = [];
  let answer = 'no';
  const use = new BrowserUse({ mode: () => 'ask', isOn: () => true, show: (picture) => void shown.push(picture), ask: async (r) => (asked.push(r), { answer: answer as never }) }, () => browser);
  const run = (name: string, input: object = {}) =>
    use
      .tools()
      .find((x) => x.name === name)!
      .run(input as never);
  const ref = (text: string, what: string) => new RegExp(`${what}.*?\\[ref=(\\w+)\\]`).exec(text)?.[1] ?? assert.fail(`no ${what} in ${text}`);

  let page = await run('open', { url: home });
  assert.match(page, /The sea/);
  assert.equal(Buffer.from(shown[0], 'base64').subarray(0, 2).toString('hex'), 'ffd8', 'a JPEG for the user');
  await run('type', { what: 'the name', ref: ref(page, 'textbox "Name"'), text: 'Ada' });
  assert.match(await run('click', { what: 'Greet', ref: ref(page, 'button "Greet"') }), /Hello Ada/);
  assert.match(await run('find', { text: 'Hello' }), /Hello Ada/);
  assert.equal(asked.length, 0);

  for (const name of ['link "Out"', 'link "Popup"', 'button "Order"']) {
    page = await run('open', { url: home });
    await assert.rejects(run('click', { what: name, ref: ref(page, name) }), /said no/, name);
  }
  assert.deepEqual(outside(), [], 'nothing was sent there');
  page = await run('open', { url: home });
  await assert.rejects(run('click', { what: 'Sly', ref: ref(page, 'link "Sly"') }), (err: Error) => /said no/.test(err.message) && !/secret/.test(err.message));
  page = await run('open', { url: home });
  await assert.rejects(run('click', { what: 'Bounce', ref: ref(page, 'link "Bounce"') }), (err: Error) => /said no/.test(err.message) && !/secret/.test(err.message), 'it was elsewhere for a moment');
  assert.equal(asked.length, 5);

  answer = 'yes';
  page = await run('open', { url: home });
  const order = { what: 'Order', ref: ref(page, 'button "Order"') };
  await assert.rejects(run('click', order), /same step again/);
  assert.match(await run('click', order), /This is \/form/);
  assert.ok(outside().some((h) => h.startsWith('POST') && h.endsWith('/form')));
  await run('open', { url: `${away}/again` });
  assert.equal(asked.length, 6, 'asked once');

  page = await run('open', { url: home });
  const alert = await run('click', { what: 'Alert', ref: ref(page, 'button "Alert"') });
  assert.match(alert, /dialog/i);
  assert.match(await run('dialog', { accept: true }), /The sea/);
  assert.match(await run('resize', { width: 390, height: 844 }), /The sea/);
  await run('close');
  await assert.rejects(run('look'), /Open one first/);
});

for (const id of INSTALLED) {
  test(`${id}: uses the browser of a chat`, async (t) => {
    setUp(t);
    const { home } = await site(t);
    const { c, words, seen, say } = await talkTo(t, id);
    c.browser = () => true;
    const pictures: string[] = [];
    c.on('picture', (_, address) => pictures.push(address));
    await say('hello');
    const server = (c as any).session.toolServer as string;
    const answer = await say(words.mcp(server, 'browser_open', { url: home }));
    assert.match(answer, /The sea/, JSON.stringify([answer, seen.errors, seen.infos]));
    assert.deepEqual([seen.errors, seen.asked, pictures], [[], [], [home]]);
    assert.ok(
      seen.calls.some((x) => x.name === 'mcp__browser__open' && x.summary === home),
      JSON.stringify(seen.calls),
    );
    const picture = await say(words.mcp(server, 'browser_picture', {}));
    // Pi passes a picture on as a message of its own, after the answer of the tool.
    assert.match(picture, /A picture of|Attached image/);
  });
}

test('claude: uses the browser of a chat', { skip: !claudeIsInstalled() }, async (t) => {
  setUp(t);
  const { home } = await site(t);
  for (const name of Object.keys(process.env)) if (/^(?:CLAUDE|ANTHROPIC)/.test(name)) delete process.env[name];
  const calls = [
    { tool: 'ToolSearch', input: { query: 'select:mcp__browser__open' } },
    { tool: 'mcp__browser__open', input: { url: home } },
  ];
  const api = await standInClaude(1, (_, time) => calls[time - 1] ?? 'report');
  Object.assign(process.env, { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'none', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', NO_PROXY: '127.0.0.1' });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-browser-')));
  const asked: string[] = [];
  const c = new Conversation(dir, async (message) => (asked.push(message), 'yes'), agents);
  c.useAgent('claude', false);
  (c as any).replyMode = 'text';
  c.browser = () => true;
  const errors: string[] = [];
  c.on('error', (e) => errors.push(e));
  t.after(async () => {
    await c.detach();
    c.dispose();
    api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await c.sendText('go');
  await until(
    () => !c.busy && /The sea/.test(api.gave.get(1) ?? ''),
    () => `the page, which is ${JSON.stringify([...api.gave, errors, asked])}`,
    30_000,
  );
  assert.deepEqual([errors, asked.filter((a) => /browser|website/.test(a))], [[], []]);
});
