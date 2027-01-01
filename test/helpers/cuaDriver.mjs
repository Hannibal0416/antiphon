// A pretend Cua Driver: speaks MCP like the real one, for one or more apps whose windows are in the file PRETEND_APPS.
// It writes down what it was asked to do in PRETEND_LOG.
import * as fs from 'node:fs';
import { createInterface } from 'node:readline';

const state = () => JSON.parse(fs.readFileSync(process.env.PRETEND_APPS, 'utf8'));
const [, , first, second] = process.argv;
if (first === '--version') console.log(`cua-driver ${state().version}`);
else if (first === 'permissions' && second === 'status') {
  console.log(JSON.stringify(state().permissions));
  process.exit(1);
} else if (first === 'telemetry') console.log(`Telemetry: ${state().reports ? 'enabled' : 'disabled'} (source: default)`);
else {
  const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === 'initialize') return send({ id, result: { serverInfo: { name: 'cua-driver', version: state().version }, capabilities: {} } });
    if (method !== 'tools/call') return;
    fs.appendFileSync(process.env.PRETEND_LOG, `${JSON.stringify([params.name, params.arguments, process.env.CUA_DRIVER_RS_TELEMETRY_ENABLED])}\n`);
    if (state().pending) {
      const refusal = { code: 'permissions_pending', message: 'pending' };
      return send({ id, result: { isError: true, content: [{ type: 'text', text: 'pending' }], structuredContent: { refusal } } });
    }
    if (params.name === 'list_windows') return send({ id, result: { content: [], structuredContent: { windows: state().windows } } });
    send({ id, result: { content: [{ type: 'text', text: 'done' }], structuredContent: {} } });
  });
}
