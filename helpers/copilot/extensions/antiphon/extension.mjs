// Started by Copilot, for a conversation in Antiphon only. The Agent Client Protocol has no way to move one command to the
// background, or to stop one, and a Copilot extension has. This only passes on what the user presses in Antiphon.
import net from 'node:net';
import { createInterface } from 'node:readline';
import { joinSession } from '@microsoft/copilot-sdk/extension';

const session = await joinSession({});
/** Nothing else can be asked for. */
const ALLOWED = ['list', 'getProgress', 'promoteToBackground', 'cancel'];

const antiphon = net.connect(process.env.ANTIPHON_COPILOT ?? '');
const send = (m) => antiphon.write(`${JSON.stringify(m)}\n`);
antiphon.on('connect', () => send({ ready: true }));
antiphon.on('error', () => process.exit(0));
antiphon.on('close', () => process.exit(0));
createInterface({ input: antiphon }).on('line', async (line) => {
  const { id, method, params } = JSON.parse(line);
  try {
    if (!ALLOWED.includes(method)) throw new Error(`${method} is not allowed`);
    send({ id, result: await session.rpc.tasks[method](params) });
  } catch (err) {
    send({ id, error: err instanceof Error ? err.message : String(err) });
  }
});
