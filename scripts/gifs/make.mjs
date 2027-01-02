// Makes the moving pictures of the README from Antiphon's real pages, with invented content.
//   npm run build && node scripts/gifs/make.mjs [talk|workflow|screen|agents|team|board]
// Needs Google Chrome and ffmpeg. Nothing of the user's screen, projects or accounts is in them.
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import * as esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '../..');
const names = process.argv[2] ? [process.argv[2]] : ['talk', 'workflow', 'screen', 'agents', 'team', 'board'];
const [HEIGHT, STEP] = [700, 100];
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-gifs-'));
process.on('exit', () => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

// The pages as the extension makes them, apart from the rules about where scripts may come from.
await esbuild.build({
  stdin: { contents: "export { pageHtml } from '@antiphon/core/panel/html'; export { hubHtml } from '@antiphon/core/hub/html';", resolveDir: root, loader: 'ts' },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: path.join(work, 'html.mjs'),
  logLevel: 'error',
});
const { pageHtml, hubHtml } = await import(path.join(work, 'html.mjs'));
const css = ['hub', 'file', 'agents', 'skills', 'hooks', 'copies', 'workflows', 'runs', 'inbox', 'assistants', 'board', 'accounts', 'apps', 'schedules'].map((s) => `/dist/styles/${s}.css`);
const inside = (html) =>
  html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '<link rel="stylesheet" href="/scripts/gifs/theme.css"><script>window.acquireVsCodeApi = () => parent.pageApi(window);</script>');
const pages = {
  '/panel': () => inside(pageHtml({ css: '/dist/styles/panel.css', script: '/dist/panel.js', cspSource: '', nonce: 'n' })),
  '/hub': () => inside(hubHtml({ css: [...css, '/dist/hub.css'], dist: '/dist', script: '/dist/hub.js', cspSource: '', nonce: 'n', folded: true })),
};
const TYPES = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pages[pathname]) return res.setHeader('content-type', 'text/html').end(pages[pathname]());
  const file = path.join(root, pathname.startsWith('/scripts/') ? '' : 'dist/vscode', pathname);
  if (!/^\/(media|dist|scripts\/gifs)\//.test(pathname) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.setHeader('content-type', TYPES[path.extname(file)] ?? 'text/plain').end(fs.readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/scripts/gifs/stage.html`;

const make = async (name) => {
  const WIDTH = name === 'board' || name === 'workflow' ? 1220 : 1120; // room for its columns
  const chrome = spawn(
    process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${work}/${name}-chrome`, '--no-first-run', '--hide-scrollbars', `--window-size=${WIDTH},${HEIGHT}`, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  try {
    const port = await new Promise((resolve, reject) => {
      let text = '';
      chrome.stderr.on('data', (d) => /127\.0\.0\.1:(\d+)/.test((text += d)) && resolve(RegExp.$1));
      chrome.on('exit', () => reject(new Error(`Chrome stopped: ${text}`)));
    });
    const [{ webSocketDebuggerUrl }] = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === 'page');
    const ws = new WebSocket(webSocketDebuggerUrl);
    await new Promise((resolve) => (ws.onopen = resolve));
    const waiting = new Map();
    const problems = [];
    let last = 0;
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    };
    const call = (method, params = {}) =>
      new Promise((resolve, reject) => {
        waiting.set(++last, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
        ws.send(JSON.stringify({ id: last, method, params }));
      });
    const run = async (expression) => {
      const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description}`);
      return r.result.value;
    };
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
    await call('Page.navigate', { url: `${base}#${name}` });
    for (let i = 0; !(await run('window.ready === true').catch(() => false)); i++) {
      if (i > 100) throw new Error(`${name}: the pages didn't load. ${problems.join('\n')}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    // Equal pictures become one that stays longer.
    const list = [];
    let before = '';
    for (let more = true; more;) {
      more = await run(`tick(${STEP})`);
      const { data } = await call('Page.captureScreenshot', { format: 'png' });
      if (data === before) list.at(-1).ms += STEP;
      else {
        const file = path.join(work, `${name}-${String(list.length).padStart(4, '0')}.png`);
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        list.push({ file, ms: STEP });
      }
      before = data;
    }
    if (problems.length) throw new Error(`${name}: ${problems.join('\n')}`);
    const all = path.join(work, `${name}.txt`);
    // The last one twice: ffmpeg ignores the time of the last.
    fs.writeFileSync(all, `${list.map((p) => `file '${p.file}'\nduration ${p.ms / 1000}`).join('\n')}\nfile '${list.at(-1).file}'\n`);
    const gif = path.join(root, 'docs/images', `${name}.gif`);
    execFileSync('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      all,
      '-vf',
      'fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=200:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
      '-loop',
      '0',
      gif,
    ]);
    if (process.env.KEEP) fs.cpSync(work, process.env.KEEP, { recursive: true, filter: (f) => f === work || f.endsWith('.png') });
    console.log(`${name}.gif: ${list.length} pictures, ${(list.reduce((n, p) => n + p.ms, 0) / 1000).toFixed(1)} s, ${(fs.statSync(gif).size / 1e6).toFixed(2)} MB`);
  } finally {
    chrome.removeAllListeners('exit');
    const gone = new Promise((resolve) => chrome.once('exit', resolve));
    chrome.kill();
    await gone;
  }
};
const results = await Promise.allSettled(names.map(make));
server.close();
server.closeAllConnections();
for (const r of results) if (r.reason) console.error(r.reason.message);
process.exit(results.some((r) => r.reason) ? 1 : 0);
