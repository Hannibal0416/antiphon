import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appName } from '../host';
import { run } from '../board/gh';
import { toolEnv } from '../config';

const WAIT_MS = 5000;
const CURL_SECONDS = 12;
/** `run` stops it after 30. */
const UPLOAD_SECONDS = 25;

/**
 * Reaches a messenger like `fetch`, and through the curl of macOS if that doesn't answer: in some windows the one of VS Code
 * never does. Asking twice does no harm, except for a post, which goes the way that worked for the question before it.
 */
export function reachFetch(
  name: string,
  isPost: (url: string, init?: RequestInit) => boolean,
  log: (text: string) => void,
  o: { fetch?: typeof fetch; curl?: typeof curl; waitMs?: number } = {},
): typeof fetch {
  let blocked = false;
  return async (url, init) => {
    if (!blocked && isPost(String(url), init)) return (o.fetch ?? fetch)(url, init);
    if (!blocked) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('no answer')), o.waitMs ?? WAIT_MS)));
      try {
        return await Promise.race([(o.fetch ?? fetch)(url, init), late]);
      } catch (err) {
        const { message, cause } = err as Error;
        log(`${appName()} can not reach ${name} (${message}${cause ? `, ${(cause as Error).message}` : ''}); trying curl`);
      } finally {
        clearTimeout(timer);
      }
    }
    const answer = await (o.curl ?? curl)(String(url), init);
    blocked = true;
    return answer;
  };
}

export const isSlackPost = (url: string): boolean => /\/api\/(chat\.postMessage|files\.completeUploadExternal)$|^https:\/\/files\.slack\.com\/upload\//.test(url);
export const isDiscordPost = (_: string, init?: RequestInit): boolean => init?.method === 'POST';
export const isTelegramPost = (url: string): boolean => /\/send(Message|Voice|Photo)$/.test(url);

/** The settings go in on standard input, because arguments, and with them the token, can be seen by other programs. */
async function curl(url: string, init: RequestInit = {}): Promise<Response> {
  const quoted = (text: string) => `"${text.replace(/[\\"]/g, '\\$&').replace(/[\r\n]/g, '')}"`;
  // A file can't be written in the settings.
  const upload = init.body instanceof Uint8Array ? fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-post-')) : undefined;
  const file = upload && path.join(upload, 'body');
  if (file) fs.writeFileSync(file, init.body as Uint8Array, { mode: 0o600 });
  const config = [
    `url = ${quoted(url)}`,
    `request = ${init.method === 'GET' ? 'GET' : 'POST'}`,
    'proto = "=https"',
    'silent',
    `max-time = ${file ? UPLOAD_SECONDS : CURL_SECONDS}`,
    ...[...new Headers(init.headers)].map(([name, value]) => `header = ${quoted(`${name}: ${value}`)}`),
    ...(init.method === 'GET' ? [] : [file ? `data-binary = ${quoted(`@${file}`)}` : `data-raw = ${quoted(String(init.body ?? ''))}`]),
    'write-out = "\\n%{http_code}"',
  ].join('\n');
  const { code, stdout } = await run('/usr/bin/curl', ['--disable', '--config', '-'], { env: toolEnv(), input: config, bytes: true }).finally(
    () => upload && fs.rmSync(upload, { recursive: true, force: true }),
  );
  const end = stdout.lastIndexOf('\n');
  const status = Number(stdout.slice(end + 1));
  if (code !== 0 || !(status >= 200)) throw new Error(`curl stopped with ${code}`);
  return new Response(Buffer.from(stdout.slice(0, end), 'latin1'), { status });
}
