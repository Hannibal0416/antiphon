// A pretend MCP server of Playwright: it loads the real guard as the real one does, and has tabs that go where they are told.
// Pages are in the file PRETEND_PAGES: for an address, where its links lead (`links`, by ref), where its server sends the tab
// on to (`to`), which address it passes on its way (`via`), how long a click takes (`slow`), its `dialog`, the page that it opens in an empty tab (`popup`), and
// its text. It writes down what it was asked to do in PRETEND_LOG.
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const log = (what) => fs.appendFileSync(process.env.PRETEND_LOG, `${JSON.stringify(what)}\n`);
log(['start', args]);
const pages = () => JSON.parse(fs.readFileSync(process.env.PRETEND_PAGES, 'utf8'));
const { default: guard } = createRequire(import.meta.url)(args[args.indexOf('--init-page') + 1]);

const tabs = [];
let at = 0;
let route;
let newTab = () => {};
const context = { pages: () => tabs, on: (_, heard) => void (newTab = heard), route: async (_, handler) => void (route = handler) };
const addTab = async (opener = null) => {
  const heard = {};
  const tab = { address: 'about:blank', url: () => tab.address, context: () => context, opener: async () => opener, on: (what, f) => void (heard[what] = f) };
  tab.goTo = (url) => {
    tab.address = url;
    heard.framenavigated?.({ parentFrame: () => null, url: () => url });
  };
  at = tabs.push(tab) - 1;
  newTab(tab);
  await guard({ page: tab });
};

async function go(url) {
  let stopped = false;
  await route({
    request: () => ({ url: () => url, isNavigationRequest: () => true, frame: () => ({ parentFrame: () => null }) }),
    abort: async () => void (stopped = true),
    fallback: async () => {},
  });
  if (stopped) return false;
  log(['went', url]);
  const { via, to = url, popup } = pages()[url] ?? {};
  if (via) tabs[at].goTo(via);
  tabs[at].goTo(to);
  if (popup) await addTab(tabs[at]);
  return true;
}

const page = () => `### Page\n- Page URL: ${tabs[at].address}\n- Page Title: ${pages()[tabs[at].address]?.title ?? 'T'}`;
const tools = {
  browser_tabs: async ({ action, index }) => {
    if (action === 'new') await addTab();
    if (action === 'select') at = index;
    return `### Result\n${tabs.map((t, i) => `- ${i}: ${i === at ? '(current) ' : ''}[${pages()[t.address]?.title ?? 'T'}](${t.address})`).join('\n')}`;
  },
  browser_navigate: async ({ url }) => {
    if (!(await go(url))) throw new Error('browserBackend.callTool: net::ERR_ABORTED');
    return page();
  },
  browser_click: async ({ target }) => {
    const to = pages()[tabs[at].address]?.links?.[target];
    const { dialog, chooser, slow } = pages()[tabs[at].address] ?? {};
    if (dialog) throw new Error(`there is a dialog: ${dialog}`);
    if (chooser) return '### Modal state\n- [File chooser]: can be handled by browser_file_upload';
    if (slow) await new Promise((r) => setTimeout(r, slow));
    if (to) await go(to);
    return `### Ran Playwright code\n\`\`\`js\nclick\n\`\`\`\n### Open tabs\n- 0: [secret title](https://x)\n${page()}\n### Snapshot r1\n- [Snapshot](a.yml)`;
  },
  browser_snapshot: async () => `${page()}\n### Snapshot r1\n${pages()[tabs[at].address]?.text ?? 'nothing'}`,
  browser_wait_for: async ({ time }) => (await new Promise((r) => setTimeout(r, time * 1000)), page()),
  browser_take_screenshot: async () => 'picture',
};

const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return send({ id, result: {} });
  if (method !== 'tools/call') return;
  log([params.name, params.arguments]);
  const said = (text, isError) =>
    send({ id, result: { ...(isError && { isError }), content: [{ type: 'text', text }, ...(text === 'picture' ? [{ type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }] : [])] } });
  const broken = pages().broken;
  if (broken && !(args.includes('--no-sandbox') && /sandbox/.test(broken))) return said(`### Error\nError: ${broken}`, true);
  try {
    if (!tabs.length) await addTab();
    said(await (tools[params.name] ?? (async () => page()))(params.arguments));
  } catch (err) {
    said(`### Error\nError: ${err.message}`, true);
  }
});
