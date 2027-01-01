import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import type { Socket } from 'node:net';
import * as path from 'node:path';
import { fakeTailscale, LOGIN } from './phone';

/** Nobody can have such a name, so it is never looked up successfully, as on a Mac without MagicDNS. */
export const nameOf = (mac: string): string => `${mac.toLowerCase()}.antiphon.invalid`;

/** The program of Tailscale on one of two Macs of the same user. The other one is at this computer too, but with another address. */
export function macInTailnet(home: string, mac: string, other: string) {
  const it = fakeTailscale(home);
  it.change((s) => {
    s.status.Self = { ...s.status.Self, DNSName: `${nameOf(mac)}.`, HostName: mac };
    s.status.Peer = { k: { DNSName: `${nameOf(other)}.`, HostName: other, OS: 'macOS', UserID: s.status.Self.UserID, Online: true, TailscaleIPs: ['::1'] } };
  });
  // The app takes the PATH of a login shell, where macOS puts a Tailscale that is installed before the pretended one.
  fs.writeFileSync(path.join(home, '.profile'), 'PATH="$HOME/bin:$PATH"\n');
  return it;
}

/** A certificate for this name, as Tailscale has one for each Mac. `ca` is what an app has to know to believe it. */
export function certificateFor(dir: string, name: string): { key: Buffer; cert: Buffer; ca: string } {
  const at = (file: string) => path.join(dir, file);
  const config = `[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=${name}\n[v3]\nsubjectAltName=DNS:${name}\nbasicConstraints=critical,CA:TRUE\n`;
  fs.writeFileSync(at('tls.cnf'), config);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', at('tls.key'), '-out', at('tls.pem'), '-config', at('tls.cnf')], { stdio: 'ignore' });
  return { key: fs.readFileSync(at('tls.key')), cert: fs.readFileSync(at('tls.pem')), ca: at('tls.pem') };
}

/**
 * What `tailscale serve` does on the Mac that lets others in: takes https at its address, and passes it on to the port on the Mac
 * itself with the name of the user. `cut()` is as if that Mac were asleep, until `back()`.
 */
export async function serveAt(port: number, { key, cert }: { key: Buffer; cert: Buffer }) {
  const sockets = new Set<Socket>();
  const server = https.createServer({ key, cert });
  const on = (req: http.IncomingMessage) => http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: { ...req.headers, 'Tailscale-User-Login': LOGIN }, agent: false });
  server.on('request', (req, res) => {
    const next = on(req);
    next.on('response', (answer) => (res.writeHead(answer.statusCode!, answer.headers), answer.pipe(res)));
    next.on('error', () => res.writeHead(502).end());
    req.pipe(next);
  });
  server.on('upgrade', (req, socket, head) => {
    const next = on(req);
    next.on('error', () => socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n'));
    next.on('response', (answer) => {
      socket.write(`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\nConnection: close\r\n\r\n`);
      answer.pipe(socket);
    });
    next.on('upgrade', (answer, there, first) => {
      const headers = Object.entries(answer.headers).map(([name, value]) => `${name}: ${String(value)}\r\n`);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers.join('')}\r\n`);
      if (first.length) socket.write(first);
      if (head.length) there.write(head);
      socket.pipe(there).pipe(socket);
      for (const [a, b] of [
        [socket, there],
        [there, socket],
      ] as const) {
        a.on('error', () => b.destroy());
        a.on('close', () => b.destroy());
      }
    });
    next.end();
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  });
  const listen = () => new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '::1', resolve));
  const cut = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      for (const socket of sockets) socket.destroy();
    });
  await listen();
  return { cut, back: listen };
}
