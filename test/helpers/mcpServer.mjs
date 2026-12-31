// A small MCP server. `--fail` stops with a complaint that has its key in it, `--quiet` never answers.
import { createInterface } from 'node:readline';
if (process.argv.includes('--fail')) {
  console.error(`the token ${process.env.TOKEN} is wrong`);
  process.exit(3);
}
console.log('not a message');
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined || process.argv.includes('--quiet')) return;
  const result = method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } } : { tools: [{ name: `has-${process.env.TOKEN}` }] };
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});
