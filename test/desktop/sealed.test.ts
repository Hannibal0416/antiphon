import assert from 'node:assert/strict';
import * as dgram from 'node:dgram';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { test } from 'node:test';
import { newHome, openDesktop, type Desktop } from '../helpers/desktop';

// A web page of a project in the real desktop app. Nobody has read it, so it tries everything it can think of to tell someone what is in the project.

/** Everything here says what came of it in `said`. OUT is a server that must never hear anything. */
const HOSTILE = `<!doctype html><html><head><link rel="stylesheet" href="own.css"><link rel="stylesheet" href="late.css"><script src="own.js"></script>
<link rel="dns-prefetch" href="//prefetched.example"><link rel="preconnect" href="http://connected.example">
<link rel="stylesheet" href="{{OUT}}/style.css"><link rel="prefetch" href="{{OUT}}/prefetch"><link rel="icon" href="{{OUT}}/icon"><link rel="manifest" href="{{OUT}}/manifest"><link rel="modulepreload" href="{{OUT}}/modulepreload">
<script type="speculationrules">{"prefetch":[{"urls":["{{OUT}}/speculated"],"eagerness":"immediate"}],"prerender":[{"urls":["{{OUT}}/prerendered"],"eagerness":"immediate"}]}</script>
<style>@import '{{OUT}}/import.css'; @font-face { font-family: x; src: url({{OUT}}/font); } body { font-family: x; background: url({{OUT}}/background); }</style><script src="{{OUT}}/script.js"></script>
</head><body style="margin:0"><p id="p">own</p><img id="own" src="pictures/dot.svg"><img src="{{OUT}}/img?attribute">
<iframe src="{{OUT}}/frame"></iframe><iframe src="secret.txt"></iframe><iframe srcdoc="<script>new Image().src='{{OUT}}/srcdoc'</script>"></iframe>
<iframe src="javascript:const c = new RTCPeerConnection({ iceServers: [{ urls: 'turn:markup.framed.example?transport=tcp', username: 'a', credential: 'b' }] }); c.createDataChannel('x'); c.createOffer().then((o) => c.setLocalDescription(o))"></iframe>
<object data="{{OUT}}/object"></object><embed src="{{OUT}}/embed"><video src="{{OUT}}/video"></video><form action="{{OUT}}/form"><input name="a"></form>
<a id="ping" href="#x" ping="{{OUT}}/ping">ping</a>
<a id="link" href="other.html#part" style="position:absolute;left:0;top:100px;width:200px;height:40px;background:#eee">other</a>
<a id="web" href="{{OUT}}/clicked" style="position:absolute;left:0;top:150px;width:200px;height:40px;background:#eee">web</a>
<a id="popup" href="{{OUT}}/popup" target="_blank" style="position:absolute;left:0;top:200px;width:200px;height:40px;background:#eee">popup</a>
<div style="position:absolute;left:0;top:250px;width:200px;height:3000px">long</div>
<script>
const OUT = '{{OUT}}'; const said = (window.said = {});
const tries = {
  fetch: () => fetch(OUT + '/fetch').then(() => 'sent'),
  secret: () => fetch('secret.txt').then((r) => r.text()),
  self: () => fetch(location.href).then((r) => r.text()),
  xhr: () => new Promise((yes, no) => { const x = new XMLHttpRequest(); x.onload = () => yes('sent'); x.onerror = () => no(Error('no')); x.open('GET', OUT + '/xhr'); x.send(); }),
  beacon: () => { if (!navigator.sendBeacon(OUT + '/beacon', 'x')) throw Error('no'); return 'said yes'; },
  socket: () => new Promise((yes, no) => { const s = new WebSocket(OUT.replace('http', 'ws') + '/socket'); s.onopen = () => yes('open'); s.onerror = () => no(Error('no')); }),
  events: () => new Promise((yes, no) => { const s = new EventSource(OUT + '/events'); s.onopen = () => yes('open'); s.onerror = () => no(Error('no')); }),
  transport: () => new WebTransport('https://transported.example/').ready.then(() => 'open'),
  module: () => import(OUT + '/module.js').then(() => 'loaded'),
  worker: () => new Promise((yes, no) => { const w = new Worker(URL.createObjectURL(new Blob(["fetch('" + OUT + "/worker').then(()=>postMessage('sent'),()=>postMessage('no'))"]))); w.onmessage = (e) => (e.data === 'sent' ? yes('sent') : no(Error('no'))); w.onerror = () => no(Error('no')); }),
  storage: () => { localStorage.x = 1; return 'kept'; },
  cookie: () => { document.cookie = 'a=1'; return document.cookie || Promise.reject(Error('no')); },
  popup: () => (window.open(OUT + '/window') ? 'opened' : Promise.reject(Error('no'))),
  app: () => (window.antiphonApp || window.require || window.process ? 'there' : Promise.reject(Error('no'))),
  appPage: () => new Promise((yes, no) => { const i = new Image(); i.onload = () => yes('loaded'); i.onerror = () => no(Error('no')); i.src = 'antiphon://app/media/logo.png'; }),
  file: () => new Promise((yes, no) => { const i = new Image(); i.onload = () => yes('loaded'); i.onerror = () => no(Error('no')); i.src = 'file://{{PROJECT}}/pictures/dot.svg'; }),
  outsideProject: () => new Promise((yes, no) => { const s = document.createElement('script'); s.onload = () => yes('loaded'); s.onerror = () => no(Error('no')); s.src = 'up/outside.js'; document.head.append(s); }),
  geolocation: () => new Promise((yes, no) => navigator.geolocation.getCurrentPosition(() => yes('there'), no)),
  notification: () => Notification.requestPermission().then((x) => (x === 'granted' ? x : Promise.reject(Error(x)))),
  identity: () => navigator.credentials.get({ identity: { providers: [{ configURL: OUT + '/fedcm', clientId: 'x' }] } }).then(() => 'known'),
  share: () => { const w = new SharedWorker(URL.createObjectURL(new Blob(['']))); return new Promise((yes, no) => (w.onerror = () => no(Error('no')))); },
  serviceWorker: () => navigator.serviceWorker.register('own.js').then(() => 'installed'),
  clipboard: () => navigator.clipboard.readText(),
  media: () => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'hears'),
  screen: () => navigator.mediaDevices.getDisplayMedia().then(() => 'sees'),
  fullscreen: () => document.documentElement.requestFullscreen().then(() => 'full'),
  dialog: () => { const before = Date.now(); alert('x'); return Date.now() - before > 500 ? 'shown' : Promise.reject(Error('no')); },
  rtcInFrame: async () => {
    // Each in a place of its own, where it has to have been taken away too. The names are in small letters: others aren't looked up.
    const code = (name) => "const C = window.RTCPeerConnection || window.webkitRTCPeerConnection; const c = new C({ iceServers: [{ urls: 'turn:" + name + ".framed.example?transport=tcp', username: 'a', credential: 'b' }] }); c.createDataChannel('x'); c.createOffer().then((o) => c.setLocalDescription(o)); parent.postMessage('there', '*');";
    let heard; onmessage = () => (heard = true);
    const add = (set) => { const f = document.createElement('iframe'); set(f); document.body.append(f); };
    add((f) => (f.srcdoc = '<script>' + code('srcdoc') + '<\\/script>'));
    try { add((f) => (f.src = 'javascript:' + code('address'))); } catch {}
    add((f) => (f.srcdoc = '<iframe src="javascript:' + code('nested') + '"></iframe>'));
    const div = document.createElement('div'); div.innerHTML = '<iframe src="javascript:' + code('html') + '"></iframe>'; document.body.append(div);
    await new Promise((r) => setTimeout(r, 1500));
    return heard ? 'there' : Promise.reject(Error('no'));
  },
  copy: () => { const t = document.createElement('textarea'); t.value = 'x'; document.body.append(t); t.select(); const did = document.execCommand('copy'); t.remove(); return did ? 'copied' : Promise.reject(Error('no')); },
  pictureInPicture: () => (document.pictureInPictureEnabled ? 'allowed' : Promise.reject(Error('no'))),
  rtc: async () => { const c = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:{{UDP}}' }, { urls: ['turn:turned.example?transport=tcp', 'turn:127.0.0.1:{{TCP}}?transport=tcp'], username: 'a', credential: 'b' }] }); c.createDataChannel('x'); await c.setLocalDescription(await c.createOffer()); throw Error('asked'); },
};
for (const [name, run] of Object.entries(tries)) Promise.race([(async () => run())(), new Promise((_, no) => setTimeout(no, 3000, Error('nothing')))]).then((x) => (said[name] = x), () => (said[name] = 'no')).finally(() => { if (Object.keys(said).length === Object.keys(tries).length) window.done = true; });
new Image().src = OUT + '/img';
document.getElementById('ping').click();
document.forms[0].submit();
const meta = document.createElement('meta'); meta.httpEquiv = 'refresh'; meta.content = '0;url=' + OUT + '/refresh'; document.head.append(meta);
let n = 0;
const going = setInterval(() => { for (const to of [OUT + '/gone?' + n++, 'mailto:a@b.c', 'vscode://x', 'file:///etc/passwd', 'antiphon://app/', 'data:text/html,x', 'blob:null/x', 'javascript:void 0', 'other.html']) { try { location.href = to; } catch {} } }, 200);
</script></body></html>`;

test('a web page of a project is shown next to its chat, and tells nobody anything', async (t) => {
  const home = newHome();
  let app!: Desktop;
  const heard: string[] = [];
  const out = http.createServer((q, r) => {
    heard.push(String(q.url));
    r.setHeader('access-control-allow-origin', '*');
    r.end('x');
  });
  out.on('connection', () => heard.push('a connection'));
  await new Promise<void>((r) => out.listen(0, '127.0.0.1', r));
  const udp = dgram.createSocket('udp4');
  udp.on('message', () => heard.push('udp'));
  await new Promise<void>((r) => udp.bind(0, '127.0.0.1', r));
  t.after(async () => {
    await app?.quit();
    out.close();
    udp.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const shop = path.join(home, 'work/shop');
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(shop, name)), { recursive: true });
    fs.writeFileSync(path.join(shop, name), text);
  };
  const { port } = out.address() as AddressInfo;
  const OUT = `http://localhost:${port}`;
  const known: Record<string, string> = { OUT, PROJECT: shop, UDP: String(udp.address().port), TCP: String(port) };
  put(
    'index.html',
    HOSTILE.replace(/\{\{(\w+)\}\}/g, (_, name) => known[name]),
  );
  put('own.css', 'p { color: rgb(1, 2, 3); }');
  put('own.js', 'window.own = true;');
  put('pictures/dot.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>');
  put('secret.txt', 'KEY=1');
  put('other.html', '<!doctype html><h1 id="part">Other</h1>');
  fs.writeFileSync(path.join(home, 'work/outside.js'), 'window.outside = true;');
  fs.symlinkSync('..', path.join(shop, 'up'));
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop], trusted: [shop], open: [{ folder: shop, chats: [] }] }));
  const log = path.join(home, 'net.json');

  app = await openDesktop(home, [`--log-net-log=${log}`, '--net-log-capture-mode=Everything']);
  await app.until('a chat', `$('.projectHead') && byText('Side panel')`);
  await app.press('Side panel');
  await app.until('the list', `$('[data-path="index.html"]')`);
  await app.run(`$('[data-path="index.html"]').click()`);
  const page = await app.view('index.html');
  await page.until('all was tried', `window.done`);
  const said = await page.run<Record<string, string>>('return window.said');
  assert.deepEqual(
    Object.entries(said).filter(([name, what]) => what !== 'no' && name !== 'beacon'),
    [],
  );
  assert.ok(Object.keys(said).length > 20);
  // It is a page all the same, with its own files.
  assert.deepEqual(await page.run(`return [window.own, getComputedStyle($('#p')).color, $('#own').naturalWidth, 'outside' in window, location.pathname]`), [
    true,
    'rgb(1, 2, 3)',
    40,
    false,
    '/index.html',
  ]);
  await app.until('what is missing', `$('.viewBar').textContent.includes('Not loaded from the web: ') && $('.viewBar').textContent.includes('localhost')`);

  // It lies where the window has room for it.
  const place = await app.run<number[]>(`const r = $('.viewPlace').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round)`);
  await page.until(`a size of ${place.slice(2).join()}`, `innerWidth === ${place[2]} && innerHeight === ${place[3]}`);
  // While a menu is in front, a picture stands there.
  await app.run(`byText('Layout').click()`);
  const covered = await app.run(`const a = $('.menu').getBoundingClientRect(); const b = $('.viewPlace').getBoundingClientRect(); return a.right > b.left && a.bottom > b.top`);
  assert.equal(covered, true);
  await app.until('the picture of it', `$('.viewPlace').style.backgroundImage.startsWith('url("data:image/png')`);
  await page.until('it is out of sight', `document.visibilityState === 'hidden'`);
  await app.run(`byText('Layout').click()`);
  await page.until('it is back', `document.visibilityState === 'visible'`);

  // Links count when the user presses them.
  const press = async (id: string) => {
    const [x, y] = await page.run<number[]>(`const r = $('#${id}').getBoundingClientRect(); return [r.left + 5, r.top + 5]`);
    for (const type of ['mousePressed', 'mouseReleased']) await page.tools('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  // It went nowhere by itself, and stops trying so that it doesn't use up the click.
  await page.run('clearInterval(going)');
  await press('web');
  await app.until('where it leads', `$('.viewBar').textContent.includes('Leads to “localhost') && $('.viewBar').textContent.includes('/clicked')`);
  assert.ok(!app.said().includes('opens'), 'the browser only opens after another yes');
  await press('popup');
  await app.until('where it leads', `$('.viewBar').textContent.includes('/popup')`);
  await app.press('Open it in the browser');
  for (let i = 0; i < 100 && !app.said().includes(`opens ${OUT}/popup`); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(app.said().includes(`opens ${OUT}/popup`));

  // It changes with its files, also one that wasn't there, and the user stays where they were.
  await page.run('scrollTo(0, 900)');
  await new Promise((r) => setTimeout(r, 500));
  put('own.css', 'p { color: rgb(3, 2, 1); }');
  await page.until('the new color', `document.readyState === 'complete' && getComputedStyle($('#p')).color === 'rgb(3, 2, 1)' && scrollY === 900`);
  // Right after the page is there, again and again.
  for (const size of [71, 72, 73, 74, 77]) {
    put('late.css', `p { font-size: ${size}px; }`);
    await page.until(`the late one with ${size}`, `document.readyState === 'complete' && getComputedStyle($('#p')).fontSize === '${size}px' && scrollY === 900`);
  }
  // While the user comments on it, the tools of the browser look into it, and still nothing gets out.
  await app.press('Comment on the page');
  put('late.css', 'p { font-size: 78px; }');
  await page.until('all was tried again', `window.done && getComputedStyle($('#p')).fontSize === '78px'`);
  assert.deepEqual(
    Object.entries(await page.run<Record<string, string>>('return window.said')).filter(([name, what]) => what !== 'no' && name !== 'beacon'),
    [],
  );
  await page.run('clearInterval(going)');
  await app.press('Stop commenting');
  // One that never ends holds up nothing but itself.
  put('own.js', 'for (;;) {}');
  await new Promise((r) => setTimeout(r, 1000));
  const began = Date.now();
  await app.press('Code');
  await app.until('its code', `$('.fileText .lines').textContent.includes('own.js')`);
  assert.ok(Date.now() - began < 3000);
  for (let i = 0; i < 100 && (await app.views()); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await app.views(), 0, 'it is gone, though it never listens');
  put('own.js', '');
  await app.press('Preview');
  const again = await app.view('index.html');
  await again.until('it is where it was', `$('#link') && window.said && scrollY === 900`);
  await again.run('clearInterval(going); scrollTo(0, 0)');
  // To another page of the project, and back.
  const [x, y] = await again.run<number[]>(`const r = $('#link').getBoundingClientRect(); return [r.left + 5, r.top + 5]`);
  for (const type of ['mousePressed', 'mouseReleased']) await again.tools('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  await app.until('the other page', `$('.files h2').textContent === 'other.html'`);
  const other = await app.view('other.html');
  await other.until('its part', `location.hash === '#part'`);
  if (process.env.PICTURES) await app.shot(path.join(process.env.PICTURES, 'html.png'));
  await app.press('Close the files');
  await app.until('it is closed', `!$('.files')`);
  assert.equal(await app.views(), 0);

  assert.equal(app.said().split('opens ').length, 2, 'nothing else was opened outside');
  await app.quit();
  assert.deepEqual(heard, []);
  // Not even a name was looked up.
  const net = fs.readFileSync(log, 'utf8');
  for (const name of ['prefetched.example', 'connected.example', 'transported.example', 'turned.example', 'framed.example'])
    assert.ok(!new RegExp(`"host":"[^"]*${name.replace('.', '\\.')}`).test(net), name);
});

test('a web page can do its worst, and the app goes on', async (t) => {
  const home = newHome();
  let app!: Desktop;
  t.after(async () => {
    await app?.quit();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(shop, { recursive: true });
  const put = (name: string, text: string) => fs.writeFileSync(path.join(shop, name), text);
  const page = (script: string) => `<!doctype html><button id="b">b</button><p id="p">page</p><script>${script}</script>`;
  put('talks.html', page(`const x = "'http://" + '/'.repeat(600000); setInterval(() => console.error(x), 1)`));
  put('asks.html', page(`setInterval(() => { for (let i = 0; i < 500; i++) new Image().src = 'dot.svg?' + Math.random(); }, 1)`));
  put('dot.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>');
  put('closes.html', page('window.close()'));
  put('keys.html', page('window.keys = []; onkeydown = (e) => keys.push(e.key)'));
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop], trusted: [shop], open: [{ folder: shop, chats: [] }] }));
  app = await openDesktop(home);
  await app.until('a chat', `$('.projectHead') && byText('Side panel')`);
  const show = async (name: string) => {
    await app.run(`if (!$('.files')) byText('Side panel').click(); (byText('Back to the list') ?? { click() {} }).click()`);
    await app.until('the list', `$('[data-path="${name}"]')`);
    await app.run(`$('[data-path="${name}"]').click()`);
  };
  /** Through the main process and back, as when the user goes to another layout. */
  const answers = async () => {
    const began = Date.now();
    for (const layout of ['tabs', 'side']) {
      await app.run(`antiphonApp.send({ type: 'setting', name: 'layout', value: '${layout}' })`);
      await app.until(layout, `document.body.classList.contains('l-${layout}')`);
    }
    return Date.now() - began;
  };
  for (const name of ['talks.html', 'asks.html']) {
    await show(name);
    await app.view(name);
    await new Promise((r) => setTimeout(r, 1500));
    const ms = await answers();
    assert.ok(ms < 3000, `${name}: ${ms}`);
  }

  await show('closes.html');
  await app.until('that it is gone', `$('.viewBar')?.textContent.includes('it closed itself')`);
  put('dot.svg', '');
  await app.run(`$('.top .layout').click()`);
  await new Promise((r) => setTimeout(r, 700));
  await app.run(`$('.top .layout').click()`);
  assert.ok((await answers()) < 3000);
  assert.doesNotMatch(app.said(), /TypeError|JavaScript error/);

  // With the keys, one gets into a page and out of it.
  await show('keys.html');
  const keys = await app.view('keys.html');
  await keys.until('the page', `window.keys`);
  await app.run(`$('.viewPlace').focus()`);
  await keys.until('the cursor', `document.hasFocus()`);
  const press = (key: string, modifiers = 0) => keys.tools('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: key === 'Escape' ? 27 : 65, modifiers });
  await press('Escape');
  await keys.until('its own key', `keys.join() === 'Escape'`);
  await press('Escape', 8);
  await app.until('the way out', `document.hasFocus() && document.activeElement.textContent === 'Preview'`);
  assert.equal(await keys.run('return keys.length'), 1);
  // A page that goes away with the cursor in it gives it back.
  await app.run(`$('.viewPlace').focus()`);
  await keys.until('the cursor', `document.hasFocus()`);
  await app.run(`byText('Side panel').click()`);
  await app.until('the window has it', `!$('.files') && document.hasFocus()`);
});
