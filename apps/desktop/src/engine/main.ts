import type { EngineCommand } from '@antiphon/shared/desk/messages';
import { engine } from './engine';

// The program of an engine. Electron starts it as a process of its own, one for each open project, and it ends with the project.
const { parentPort } = process;
const receive = engine((event) => parentPort.postMessage(event));
parentPort.on('message', ({ data }: { data: EngineCommand }) => receive(data));
// Whatever fails in one agent must not end the others, as in VS Code.
process.on('unhandledRejection', (err) => parentPort.postMessage({ type: 'log', text: `${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n` }));
