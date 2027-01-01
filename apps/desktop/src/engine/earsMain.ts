import type { ForEars } from '@antiphon/shared/desk/messages';
import { ears } from './ears';

// The program for the microphone and the voice of this laptop, while the user talks with a chat of another one.
const { parentPort } = process;
const receive = ears((event) => parentPort.postMessage(event));
const failed = (err: unknown) => parentPort.postMessage({ type: 'log', text: `${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n` });
process.on('unhandledRejection', failed);
process.on('uncaughtException', failed);
parentPort.on('message', ({ data }: { data: ForEars }) => {
  try {
    receive(data);
  } catch (err) {
    failed(err);
    if (data.type === 'start') setTimeout(() => process.exit(1), 100);
  }
});
