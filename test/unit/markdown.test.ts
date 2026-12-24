import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render } from '../../src/webview/markdown';

const has = (md: string, html: string) => assert.ok(render(md).includes(html), `${html} in ${render(md)}`);
const hasNot = (md: string, html: string) => assert.ok(!render(md).includes(html), `no ${html} in ${render(md)}`);

test('formats text, tables and code', () => {
  has('**b**', '<strong>b</strong>');
  has('|a|b|\n|-|-|\n|1|2|', '<table>');
  has('```ts\nconst a = "<b>";\n```', 'hljs-keyword');
  has('```ts\nconst a = "<b>";\n```', '&lt;b&gt;');
});

test('links to files and the web', () => {
  has('`src/a.ts:4`', 'data-file="src/a.ts:4"');
  has('[f](src/b.ts#L2)', 'data-file="src/b.ts#L2"');
  has('[f](file:///p/b.ts#L2)', 'href="#" data-file="file:///p/b.ts#L2"');
  has('`npm run x`', '<code>npm run x</code>');
  has('https://x.io', 'href="https://x.io"');
  hasNot('main.py', 'http://main.py');
});

test('a reply cannot load or run anything', () => {
  hasNot('[bad](javascript:alert(1))', 'href="javascript');
  hasNot('<img src=x onerror=alert(1)>', '<img');
  hasNot('![p](http://e.example/x.png)', '<img');
  hasNot('```x"><img src=1>\nq\n```', '<img');
});
