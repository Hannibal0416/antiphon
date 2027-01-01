// A pretend MCP server of Playwright: it loads the real guard as the real one does, and has tabs that go where they are told.
// Pages are in the file PRETEND_PAGES: for an address, where its links lead (`links`, by ref), where its server sends the tab
// on to (`to`), and its text. It writes down what it was asked to do in PRETEND_LOG.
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
const context = { pages: () => tabs, route: async (_, handler) => void (route = handler) };
const addTab = async () => {
  const tab = { address: 'about:blank', url: () => tab.address, context: () => context };
  at = tabs.push(tab) - 1;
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
  tabs[at].address = pages()[url]?.to ?? url;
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
    if (to) await go(to);
    return `### Ran Playwright code\n\`\`\`js\nclick\n\`\`\`\n### Open tabs\n- 0: [secret title](https://x)\n${page()}\n### Snapshot r1\n- [Snapshot](a.yml)`;
  },
  browser_snapshot: async () => `${page()}\n### Snapshot r1\n${pages()[tabs[at].address]?.text ?? 'nothing'}`,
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
