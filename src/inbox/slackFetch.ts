import { run } from '../board/gh';
import { toolEnv } from '../config';

const WAIT_MS = 5000;
const CURL_SECONDS = 12;

/**
 * Reaches Slack like `fetch`, and through the curl of macOS if that doesn't answer: in some windows the one of VS Code
 * never does. Asking twice does no harm, except for a post, which goes the way that worked for the question before it.
 */
export function slackFetch(log: (text: string) => void, o: { fetch?: typeof fetch; curl?: typeof curl; waitMs?: number } = {}): typeof fetch {
  let blocked = false;
  return async (url, init) => {
    if (!blocked && String(url).endsWith('/chat.postMessage')) return (o.fetch ?? fetch)(url, init);
    if (!blocked) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('no answer')), o.waitMs ?? WAIT_MS)));
      try {
        return await Promise.race([(o.fetch ?? fetch)(url, init), late]);
      } catch (err) {
        const { message, cause } = err as Error;
        log(`VS Code can not reach Slack (${message}${cause ? `, ${(cause as Error).message}` : ''}); trying curl`);
      } finally {
        clearTimeout(timer);
      }
    }
    const answer = await (o.curl ?? curl)(String(url), init);
    blocked = true;
    return answer;
  };
}

/** The settings go in on standard input, because arguments, and with them the token, can be seen by other programs. */
async function curl(url: string, init: RequestInit = {}): Promise<Response> {
  const quoted = (text: string) => `"${text.replace(/[\\"]/g, '\\$&').replace(/[\r\n]/g, '')}"`;
  const config = [
    `url = ${quoted(url)}`,
    'request = POST',
    'proto = "=https"',
    'silent',
    `max-time = ${CURL_SECONDS}`,
    ...[...new Headers(init.headers)].map(([name, value]) => `header = ${quoted(`${name}: ${value}`)}`),
    `data = ${quoted(String(init.body ?? ''))}`,
    'write-out = "\\n%{http_code}"',
  ].join('\n');
  const { code, stdout } = await run('/usr/bin/curl', ['--disable', '--config', '-'], { env: toolEnv(), input: config });
  const end = stdout.lastIndexOf('\n');
  const status = Number(stdout.slice(end + 1));
  if (code !== 0 || !(status >= 200)) throw new Error(`curl stopped with ${code}`);
  return new Response(stdout.slice(0, end), { status });
}
