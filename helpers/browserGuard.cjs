// Loaded by Playwright's MCP server into its own process, not by Antiphon, for each new tab of the browser that an agent uses.
// It asks Antiphon before a tab goes anywhere, and tells it where the tabs really are: what the server says about a page could
// be made up by the page. Without Antiphon, no tab goes anywhere. CommonJS, because older versions of Node.js can't load
// anything else in this way.
const net = require('node:net');
const { createInterface } = require('node:readline');

const antiphon = net.connect(process.env.ANTIPHON_GUARD ?? '');
const waiting = new Map();
let lastId = 0;
let isGone = false;
let context;
/** For each tab: where it has been since Antiphon asked last. A page can go elsewhere and come back in the middle of a step. */
const been = new Map();
/** For a tab that a page has opened: the address of that page. It can write into an empty one. */
const openers = new Map();

antiphon.on('error', () => {}); // it is closed after that
antiphon.on('close', () => {
  isGone = true;
  for (const answer of waiting.values()) answer(false);
  waiting.clear();
});
createInterface({ input: antiphon }).on('line', (line) => {
  const { id, ok, where, fresh } = JSON.parse(line);
  if (where !== undefined) return void tell(where, fresh).catch(() => {}); // Antiphon gives up on it by itself
  waiting.get(id)?.(ok === true);
  waiting.delete(id);
});

async function tell(where, fresh) {
  const pages = context ? context.pages() : [];
  const tabs = await Promise.all(pages.map(addressOf));
  antiphon.write(`${JSON.stringify({ where, tabs, been: [...been.values()].flat() })}\n`);
  if (!fresh) return;
  for (const page of been.keys()) {
    if (openers.has(page)) been.set(page, []);
    else been.delete(page);
  }
}

/** An empty tab belongs to the page that has opened it. */
async function addressOf(page) {
  const opener = await openers.get(page);
  const url = page.url();
  return opener && (!url || url.startsWith('about:')) ? opener : url;
}

function watch(page) {
  if (openers.has(page)) return;
  been.set(page, []);
  openers.set(
    page,
    page.opener().then((opener) => opener && addressOf(opener)),
  );
  page.on('framenavigated', (frame) => !frame.parentFrame() && been.get(page)?.push(frame.url()));
  page.on('close', () => openers.delete(page)); // where it has been still counts for this step
}

function mayGo(url) {
  if (isGone) return Promise.resolve(false);
  const id = ++lastId;
  return new Promise((answer) => {
    waiting.set(id, answer);
    antiphon.write(`${JSON.stringify({ id, url })}\n`);
  });
}

/** Whether a whole tab goes somewhere, and not only a frame in it. */
function isOfTab(request) {
  if (!request.isNavigationRequest()) return false;
  try {
    return !request.frame().parentFrame();
  } catch {
    return true; // a new tab, which isn't ready yet
  }
}

exports.default = async ({ page }) => {
  if (page.context() === context) return;
  context = page.context();
  been.clear();
  context.on('page', watch);
  context.pages().forEach(watch);
  await context.route('**/*', async (route) => {
    const request = route.request();
    // `aborted` leaves the page as it is. Any other reason puts an error in its place.
    if (isOfTab(request) && !(await mayGo(request.url()))) return route.abort('aborted').catch(() => {});
    return route.fallback().catch(() => {});
  });
};
