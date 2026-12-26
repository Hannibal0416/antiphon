// What the scenes use: a clock that only moves with tick(), the page, a mouse and captions.
const $ = (s) => document.querySelector(s);
const frame = $('#page');
let now = 0;
let done = false;
let sleepers = [];
const wait = (ms) => new Promise((resolve) => sleepers.push({ at: now + ms, resolve }));

/** Moves the clock. False once the scene is over. */
async function tick(ms) {
  now += ms;
  const due = sleepers.filter((s) => s.at <= now);
  sleepers = sleepers.filter((s) => s.at > now);
  for (const s of due) s.resolve();
  await new Promise((r) => setTimeout(r, 20)); // for the page to draw
  if (failed) throw failed;
  return !done;
}

/** What the page sends to the extension. */
let onMessage = () => {};
let loaded;
const isLoaded = new Promise((resolve) => (loaded = resolve));
window.pageApi = () => ({ postMessage: (m) => (m.type === 'ready' ? loaded() : onMessage(structuredClone(m))), setState: () => {} });
const post = (...events) => events.forEach((data) => frame.contentWindow.postMessage(data, '*'));
const inPage = (s) => frame.contentDocument.querySelector(s);
const buttonOf = (text) =>
  [...frame.contentDocument.querySelectorAll('button, [role^="menuitem"], summary, .template')].find((b) => b.textContent.trim().startsWith(text) && b.getClientRects().length);

function caption(who, text = '') {
  const b = $('#caption b');
  b.textContent = who;
  b.className = who === 'You say' || who === 'You type' ? '' : who ? (who.endsWith('answers') || who.endsWith('says') ? 'agent' : 'about') : '';
  $('#caption span').textContent = text;
}

/** Moves the mouse to it. */
async function move(to) {
  const mouse = $('#mouse');
  const from = { x: mouse.offsetLeft || parseFloat(mouse.style.left) || 560, y: parseFloat(mouse.style.top) || 420 };
  mouse.style.display = 'block';
  for (let i = 1; i <= 6; i++) {
    const k = 1 - (1 - i / 6) ** 2;
    mouse.style.left = `${from.x + (to.x - from.x) * k}px`;
    mouse.style.top = `${from.y + (to.y - from.y) * k}px`;
    await wait(100);
  }
}

/** Points at something next to the page of the extension. */
async function point(selector) {
  const r = $(selector).getBoundingClientRect();
  await move({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
}

/** Moves the mouse to it and clicks. `then` runs with the click, for a caption that fits what comes up. */
async function click(find, then = () => {}) {
  const el = typeof find === 'string' ? (/^[#[]/.test(find) ? inPage(find) : buttonOf(find)) : find();
  if (!el) throw new Error(`nothing to click: ${find}`);
  el.scrollIntoView({ block: 'nearest' });
  const mouse = $('#mouse');
  const [f, r] = [frame.getBoundingClientRect(), el.getBoundingClientRect()];
  const to = { x: f.x + r.x + Math.min(r.width / 2, 90), y: f.y + r.y + r.height / 2 };
  await move(to);
  mouse.classList.add('down');
  await wait(200);
  mouse.classList.remove('down');
  el.focus({ preventScroll: true }); // as a real click does
  el.click();
  then();
  await wait(300);
}

/** Picks something in a select. Chrome shows no open list in pictures. */
async function choose(selector, value) {
  await click(selector);
  const el = inPage(selector);
  el.value = value;
  el.dispatchEvent(new frame.contentWindow.Event('change', { bubbles: true }));
  await wait(300);
}

async function type(selector, text) {
  const el = inPage(selector);
  el.focus();
  for (let i = 3; i < text.length + 3; i += 3) {
    el.value = text.slice(0, i);
    el.dispatchEvent(new frame.contentWindow.Event('input', { bubbles: true }));
    await wait(100);
  }
}

function code(lines) {
  let n = 0;
  $('#code').replaceChildren(
    ...lines.map((l) => {
      const el = document.createElement('div');
      const kind = { '+': 'new', '-': 'old' }[l[0]];
      if (kind) el.className = kind;
      el.dataset.n = kind === 'old' ? '' : ++n;
      el.textContent = kind ? l.slice(1) : l;
      return el;
    }),
  );
}

let failed;
async function play(scene, page) {
  if (page === 'hub') document.body.classList.add('hub');
  frame.src = `/${page}`;
  await isLoaded;
  scene().then(
    () => (done = true),
    (err) => (failed = err),
  );
  await new Promise((r) => setTimeout(r, 400));
  window.ready = true;
}
