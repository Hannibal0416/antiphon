import { setHost } from '@antiphon/core/host';
import { vscodeHost } from '../../apps/vscode/src/vscodeHost';

/** The real one, on top of the stand-in for VS Code. A test that needs other settings changes that stand-in. */
export const testHost = vscodeHost({ get: async () => undefined, store: async () => {}, delete: async () => {} });
setHost(testHost);
