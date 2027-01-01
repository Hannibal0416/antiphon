import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import { test, type TestContext } from 'node:test';
import { askForServer, joinServer, NoServer, PageProxy, type PageAsk } from '@antiphon/core/laptops/pages';
import { readMessage, writeMessage } from '@antiphon/core/laptops/stream';
import { freePort, guest, host } from '../helpers/laptopLink';
import { until } from '../helpers/window';

/** The server of a project, on the laptop that has it. */
async function serverAt(t: TestContext, answer: http.RequestListener, at = '127.0.0.1', port = 0) {
  const server = http.createServer(answer);
  await new Promise<void>((r) => server.listen(port, at, r));
  const stop = () => new Promise<void>((r) => (server.close(() => r()), server.closeAllConnections()));
  t.after(stop);
  return { server, stop, port: (server.address() as net.AddressInfo).port };
}

/** Two laptops with a line between them, and the proxy on the one where the user sits. */
async function laptops(t: TestContext, names: Record<string, string[]> = {}, join = joinServer) {
  const asked: PageAsk[] = [];
  const there = new Set<net.Socket>();
  const b = await host(t, {
    stream: async (_, socket) => {
      there.add(socket);
      socket.once('close', () => there.delete(socket));
      const ask = (await readMessage(socket, 10_000)) as PageAsk;
      asked.push(ask);
      await join(socket, ask.server).catch((err: Error) => (writeMessage(socket, { error: err.message }), socket.end()));
    },
  });
  const a = guest(t);
  const link = a.link(await a.pair(b.pairing.begin().code, b.port));
  link.now();
  await until(() => link.state === 'here', 'the link');
  const proxy = new PageProxy(
    async (server) => askForServer(await link.stream(), { folder: '/shop', server }),
    async (name) => {
      if (!names[name]) throw new Error(`nobody knows ${name}`);
      return names[name].map((address) => ({ address, family: net.isIP(address) }));
    },
  );
  t.after(() => proxy.close());
  const port = await proxy.listen();
  const auth = (password = proxy.password) => `Basic ${Buffer.from(`antiphon:${password}`).toString('base64')}`;
  /** As a browser asks a proxy. */
  const get = (url: string, { method = 'GET', headers = {}, body, password }: { method?: string; headers?: http.OutgoingHttpHeaders; body?: Buffer; password?: string } = {}) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; raw: string[]; body: Buffer }>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, method, path: url, headers: { Host: new URL(url).host, ...headers, ...(password !== '' && { 'Proxy-Authorization': auth(password) }) } },
        (res) => {
          const parts: Buffer[] = [];
          res.on('data', (part: Buffer) => parts.push(part));
          res.on('error', reject);
          res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, raw: res.rawHeaders, body: Buffer.concat(parts) }));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  /** As a browser does for a WebSocket and for https. */
  const connect = (to: string, password?: string) =>
    new Promise<{ status: number; socket: net.Socket }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: to, headers: { 'Proxy-Authorization': auth(password) } });
      req.on('connect', (res, socket: net.Socket) => resolve({ status: res.statusCode!, socket }));
      req.on('error', reject);
      req.end();
    });
  return { a, b, link, proxy, port, asked, there, get, connect };
}

test('laptop pages: a page gets from the server over there what it would get on that laptop', async (t) => {
  const it = await laptops(t);
  const large = randomBytes(3_000_000);
  const heard: { url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
  const { port } = await serverAt(t, (q, r) => {
    const hash = createHash('sha256');
    q.on('data', (part: Buffer) => hash.update(part));
    q.on('end', () => {
      heard.push({ url: q.url!, headers: q.headers, body: hash.digest('hex') });
      if (q.url === '/large') return void r.end(large);
      if (q.url === '/moved') return void r.writeHead(302, { Location: '/' }).end();
      if (q.url === '/same') return void r.writeHead(304, { ETag: 'x' }).end();
      r.writeHead(200, 'Fine', [
        ['Set-Cookie', 'a=1'],
        ['Set-Cookie', 'b=2'],
        ['X-Name', 'é'],
      ] as never);
      r.end(`you asked for ${q.url}`);
    });
  });
  const at = `http://localhost:${port}`;
  const page = await it.get(`${at}/cart?a=%20b`, { headers: { Cookie: 'who=me', 'Proxy-Connection': 'keep-alive' } });
  assert.deepEqual([page.status, String(page.body), page.headers['set-cookie']], [200, 'you asked for /cart?a=%20b', ['a=1', 'b=2']]);
  const direct = await new Promise<http.IncomingMessage>((resolve, reject) => http.get(`${at}/cart?a=%20b`, (res) => (res.resume(), resolve(res))).on('error', reject));
  for (const name of ['x-name', 'content-length', 'transfer-encoding', 'set-cookie']) assert.deepEqual(page.headers[name], direct.headers[name], `${name}, as without the proxy`);
  assert.deepEqual([heard[0].headers.host, heard[0].headers.cookie], [`localhost:${port}`, 'who=me']);
  assert.deepEqual(
    Object.keys(heard[0].headers).filter((name) => name.startsWith('proxy')),
    [],
    'the password is not for the server',
  );
  assert.deepEqual(it.asked, [{ folder: '/shop', server: { host: 'localhost', port } }]);

  assert.ok((await it.get(`${at}/large`)).body.equals(large));
  await it.get(`${at}/up`, { method: 'POST', body: large });
  assert.equal(heard.at(-1)!.body, createHash('sha256').update(large).digest('hex'));
  await it.get(`${at}/bits`, { method: 'POST', body: large, headers: { 'Transfer-Encoding': 'chunked' } });
  assert.equal(heard.at(-1)!.body, createHash('sha256').update(large).digest('hex'));
  assert.equal((await it.get(`${at}/`, { method: 'HEAD' })).body.length, 0);
  const moved = await it.get(`${at}/moved`);
  assert.deepEqual([moved.status, moved.headers.location], [302, '/']);
  assert.equal((await it.get(`${at}/same`)).status, 304);
  // Node itself leaves a connection after a HEAD without a length.
  const before = it.asked.length;
  for (let i = 0; i < 20; i++) await it.get(`${at}/${i}`);
  assert.ok(before < 3 && it.asked.length === before, 'not a new connection between the laptops for each');
});

test('laptop pages: what a server says bit by bit arrives that way, and ends when the page leaves', async (t) => {
  const it = await laptops(t);
  let left = false;
  let say: (text: string) => void = () => {};
  const { port } = await serverAt(t, (_, r) => {
    r.writeHead(200, { 'Content-Type': 'text/event-stream' });
    r.flushHeaders();
    say = (text) => r.write(text);
    r.on('close', () => (left = true));
  });
  const headers = { Host: `localhost:${port}`, 'Proxy-Authorization': `Basic ${Buffer.from(`antiphon:${it.proxy.password}`).toString('base64')}` };
  const res = await new Promise<http.IncomingMessage>((resolve, reject) =>
    http
      .request({ host: '127.0.0.1', port: it.port, path: `http://localhost:${port}/events`, headers }, resolve)
      .on('error', reject)
      .end(),
  );
  let heard = '';
  res.on('data', (part) => (heard += part)).on('error', () => {});
  for (const text of ['one', 'two']) {
    say(text);
    await until(() => heard.endsWith(text), text);
  }
  res.destroy();
  await until(() => left, 'the server to hear that nobody listens any more');
});

test('laptop pages: what stays open goes both ways, and for https nobody here sees what is said', async (t) => {
  const it = await laptops(t);
  const ends: string[] = [];
  const server = net.createServer((s) => s.on('data', (part) => s.write(`you said ${part}`)).on('end', () => ends.push('end')));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address() as net.AddressInfo;
  const { status, socket } = await it.connect(`localhost:${port}`);
  assert.equal(status, 200);
  let heard = '';
  socket.on('data', (part) => (heard += part));
  for (const word of ['hello', 'again']) {
    socket.write(word);
    await until(() => heard.endsWith(`you said ${word}`), word);
  }
  socket.end();
  await until(() => ends.length === 1 && socket.closed, 'the end on both sides');
  await until(() => it.there.size === 0, 'the end between the laptops');
});

test('laptop pages: a server is found wherever it listens on that laptop', async (t) => {
  const it = await laptops(t);
  const answer: http.RequestListener = (_, r) => r.end('here');
  const six = await serverAt(t, answer, '::1');
  for (const name of ['localhost', 'shop.localhost', '[::1]']) assert.equal(String((await it.get(`http://${name}:${six.port}/`)).body), 'here', name);
  const four = await serverAt(t, answer, '127.0.0.1');
  for (const name of ['localhost', '127.0.0.1']) assert.equal(String((await it.get(`http://${name}:${four.port}/`)).body), 'here', name);
  await assert.rejects(it.get(`http://[::1]:${four.port}/`));
});

test('laptop pages: whatever means a computer itself, or what is near it, is asked over there and never here', async (t) => {
  const near = Object.values(os.networkInterfaces()).flatMap((all) => (all ?? []).map((a) => a.address));
  const names = {
    'dev.shop.test': ['127.0.0.1'],
    'six.shop.test': ['::1'],
    'mixed.shop.test': ['93.184.215.14', '127.0.0.1'],
    'nas.shop.test': ['192.168.1.20'],
    'mine.shop.test': near.slice(-1),
  };
  // Nothing in the network of whoever runs this test is asked.
  const it = await laptops(t, names, () => Promise.reject(new NoServer()));
  const port = await freePort();
  for (const [host, asked] of [
    ['0.0.0.0', '0.0.0.0'],
    ['[::]', '::'],
    ['[::ffff:0.0.0.0]', '::ffff:0:0'],
    ['[::ffff:127.0.0.1]', '::ffff:7f00:1'],
    ['127.1', '127.0.0.1'],
    ['192.168.1.20', '192.168.1.20'],
    ['100.100.1.2', '100.100.1.2'],
    ['169.254.1.2', '169.254.1.2'],
    ['[fd7a:115c:a1e0::1]', 'fd7a:115c:a1e0::1'],
    ['dev.shop.test', '127.0.0.1'],
    ['six.shop.test', '::1'],
    ['mixed.shop.test', '127.0.0.1'],
    ['nas.shop.test', '192.168.1.20'],
    ['mine.shop.test', near.at(-1)!],
    // Also one that the whole web could reach.
    ...near.map((a) => [net.isIPv6(a) ? `[${a}]` : a, a]),
  ]) {
    assert.equal((await it.connect(`${host}:${port}`)).status, 502, host);
    assert.deepEqual(it.asked.pop()?.server, { host: asked, port }, host);
  }
  const real = await laptops(t, names);
  const { port: open } = await serverAt(t, (_, r) => r.end('over there'), '0.0.0.0');
  for (const host of ['0.0.0.0', 'dev.shop.test', '[::ffff:0.0.0.0]']) assert.equal(String((await real.get(`http://${host}:${open}/`)).body), 'over there', host);
});

test('laptop pages: the web is reached from here, and not through the other laptop', async (t) => {
  const it = await laptops(t, { 'cdn.example.com': ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'] });
  const dialed: unknown[] = [];
  const real = process.getBuiltinModule('node:net');
  const connect = real.connect;
  t.mock.method(real, 'connect', (o: net.TcpNetConnectOpts) => {
    if (!o.lookup) return connect(o);
    o.lookup(String(o.host), { all: true }, (_, found) => dialed.push([o.host, o.port, found]));
    const socket = new net.Socket();
    setImmediate(() => socket.destroy(new Error('no web in a test')));
    return socket;
  });
  const found = [
    { address: '93.184.215.14', family: 4 },
    { address: '2606:2800:21f:cb07:6820:80da:af6b:8b2c', family: 6 },
  ];
  assert.equal((await it.connect('cdn.example.com:443')).status, 502);
  await assert.rejects(it.get('http://cdn.example.com/a.js'));
  assert.deepEqual(dialed.slice(0, 2), [
    ['cdn.example.com', 443, found],
    ['cdn.example.com', 80, found],
  ]);
  assert.equal((await it.connect('nobody.example.com:443')).status, 502);
  assert.equal(it.asked.length, 0, 'the other laptop was not even asked');
  // And that one doesn't rely on it.
  for (const server of [
    { host: 'example.com', port: 80 },
    { host: 'localhost.example.com', port: 80 },
    { host: '93.184.215.14', port: 80 },
    { host: '2606:2800:21f:cb07:6820:80da:af6b:8b2c', port: 80 },
    { host: '127.0.0.999', port: 80 },
    { host: 'localhost', port: -1 },
    { host: 'localhost' },
    'localhost',
    undefined,
  ]) {
    const socket = new net.Socket();
    await assert.rejects(joinServer(socket, server), NoServer, JSON.stringify(server));
  }
});

test('laptop pages: another program on this Mac gets nowhere without the password', async (t) => {
  const it = await laptops(t);
  const { port } = await serverAt(t, (_, r) => r.end('secret'));
  for (const password of ['', 'x', `${it.proxy.password}x`]) {
    const res = await it.get(`http://localhost:${port}/`, { password });
    assert.deepEqual([res.status, res.body.length, res.headers['proxy-authenticate']], [407, 0, 'Basic realm="Antiphon"']);
  }
  assert.equal((await it.connect(`localhost:${port}`, 'x')).status, 407);
  assert.equal(it.asked.length, 0);
});

test('laptop pages: without a server, or without the laptop, the page fails and it is known why', async (t) => {
  const it = await laptops(t);
  const port = await freePort();
  const at = `http://localhost:${port}/cart`;
  assert.equal(it.proxy.problemAt(at), undefined);
  await assert.rejects(it.get(at), 'as if the server had hung up');
  assert.equal(it.proxy.problemAt(at), 'nothing answers there');
  assert.equal((await it.connect(`localhost:${port}`)).status, 502);
  const { stop } = await serverAt(t, (_, r) => r.end('here'), '127.0.0.1', port);
  assert.equal(String((await it.get(at)).body), 'here');
  assert.equal(it.proxy.problemAt(at), undefined, 'it is there again');

  // The server of the user starts again all the time.
  await stop();
  await assert.rejects(it.get(at));
  await serverAt(t, (_, r) => r.end('again'), '127.0.0.1', port);
  assert.equal(String((await it.get(at)).body), 'again');

  it.a.way.isOff = true;
  it.a.way.cut();
  await until(() => it.link.state === 'away', 'the break');
  await assert.rejects(it.get(at), 'though a server at this address is on this very Mac');
  assert.match(it.proxy.problemAt(at) ?? '', /Studio/);
});

test('laptop pages: a server that hangs up between two requests, or in the middle of an answer', async (t) => {
  const it = await laptops(t);
  let times = 0;
  // One that says nothing about how long a connection may be idle, and then ends it just as the next request comes.
  const server = net.createServer((s) => {
    let isFirst = true;
    s.on('error', () => {});
    s.on('data', () => {
      if (!isFirst) return void s.resetAndDestroy();
      isFirst = false;
      s.write(`HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n${++times}`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const at = `http://localhost:${(server.address() as net.AddressInfo).port}/`;
  for (const n of ['1', '2', '3']) assert.equal(String((await it.get(at)).body), n);

  const half = await serverAt(t, (_, r) => {
    r.writeHead(200, { 'Content-Length': 1000 });
    r.write('half');
    setTimeout(() => r.destroy(), 20);
  });
  await assert.rejects(it.get(`http://localhost:${half.port}/`), 'it doesn’t look complete');
  // What a server says is never an error of this app.
  const odd = net.createServer((s) => s.on('error', () => {}).on('data', () => s.end('HTTP/1.1 999999 \u0000\r\n\u0001: x\r\n\r\n')));
  await new Promise<void>((r) => odd.listen(0, '127.0.0.1', r));
  t.after(() => odd.close());
  await assert.rejects(it.get(`http://localhost:${(odd.address() as net.AddressInfo).port}/`));
});

test('laptop pages: what could change something is never asked twice, and the browser isn’t led to do it either', async (t) => {
  const it = await laptops(t);
  const done: string[] = [];
  const { port } = await serverAt(t, (q, r) => {
    if (q.method === 'GET') return void r.end('fine');
    done.push(q.method!);
    q.resume();
    // As if it crashed, or as if the line broke, after it was done.
    if (q.url === '/crash') setTimeout(() => r.destroy(), 20);
    else q.on('end', () => it.proxy.cut());
  });
  const at = `http://localhost:${port}`;
  for (const url of ['/crash', '/break'])
    for (const [method, body] of [['POST', Buffer.from('once')], ['POST'], ['DELETE'], ['PUT', Buffer.alloc(300_000)]] as const) {
      // On a connection that was used before, a browser asks again if it ends without an answer.
      await it.get(`${at}/`);
      done.length = 0;
      const said = await it.get(`${at}${url}`, { method, body });
      assert.deepEqual([said.status, done], [502, [method]], `${method} ${url}`);
      assert.match(String(said.body), /ended before .* answered/);
    }
  assert.equal(String((await it.get(`${at}/`)).body), 'fine', 'and then it goes on');
  // Nothing was asked at all here, so it may look like a server that isn't there.
  await assert.rejects(it.get(`http://localhost:${await freePort()}/`, { method: 'POST' }));
});

test('laptop pages: a server may say as much above its answer as a page does', async (t) => {
  const it = await laptops(t);
  const { port } = await serverAt(t, (_, r) => r.writeHead(200, { 'X-Long': 'x'.repeat(40_000) }).end('here'));
  const said = await new Promise<number>((resolve, reject) =>
    http
      .get(
        {
          host: '127.0.0.1',
          port: it.port,
          path: `http://localhost:${port}/`,
          maxHeaderSize: 64 * 1024,
          headers: { Host: `localhost:${port}`, 'Proxy-Authorization': `Basic ${Buffer.from(`antiphon:${it.proxy.password}`).toString('base64')}` },
        },
        (res) => (res.resume(), resolve(String(res.headers['x-long']).length)),
      )
      .on('error', reject),
  );
  assert.equal(said, 40_000);
});

test('laptop pages: with the project, all of its connections end', async (t) => {
  const it = await laptops(t);
  const { port, server } = await serverAt(t, (_, r) => r.end('here'));
  server.on('upgrade', (_, s) => s.on('error', () => {}).write('HTTP/1.1 101 x\r\n\r\n'));
  await it.get(`http://localhost:${port}/`);
  const { socket } = await it.connect(`localhost:${port}`);
  assert.equal(it.there.size, 2);
  it.proxy.cut();
  await until(() => socket.closed && it.there.size === 0, 'the end of both');
  assert.equal(String((await it.get(`http://localhost:${port}/`)).body), 'here', 'and then it goes on');
  it.proxy.close();
  await until(() => it.there.size === 0, 'the end of the last one');
  await assert.rejects(it.get(`http://localhost:${port}/`), /ECONNREFUSED/);
});
