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

antiphon.on('error', () => {}); // it is closed after that
antiphon.on('close', () => {
  isGone = true;
  for (const answer of waiting.values()) answer(false);
  waiting.clear();
});
createInterface({ input: antiphon }).on('line', (line) => {
  const { id, ok, where } = JSON.parse(line);
  if (where !== undefined) return antiphon.write(`${JSON.stringify({ where, tabs: context ? context.pages().map((p) => p.url()) : [] })}\n`);
  waiting.get(id)?.(ok === true);
  waiting.delete(id);
});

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
  await context.route('**/*', async (route) => {
    const request = route.request();
    // `aborted` leaves the page as it is. Any other reason puts an error in its place.
    if (isOfTab(request) && !(await mayGo(request.url()))) return route.abort('aborted').catch(() => {});
    return route.fallback().catch(() => {});
  });
};
