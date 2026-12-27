import type { EngineCommand } from '@antiphon/shared/desk/messages';
import { engine } from './engine';

// The program of an engine. Electron starts it as a process of its own, one for each open project, and it ends with the project.
const { parentPort } = process;
const receive = engine((event) => parentPort.postMessage(event));
// Whatever fails in one chat must not end the others, as in VS Code.
const failed = (err: unknown) => parentPort.postMessage({ type: 'log', text: `${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n` });
process.on('unhandledRejection', failed);
process.on('uncaughtException', failed);
parentPort.on('message', ({ data }: { data: EngineCommand }) => {
  try {
    receive(data);
  } catch (err) {
    failed(err);
    // Without its start there is nothing to go on with.
    if (data.type === 'start') setTimeout(() => process.exit(1), 100);
  }
});
