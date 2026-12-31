// Makes the packages from what the builds have put into dist/: Antiphon for the Mac, Antiphon for the computers that VS Code can be
// connected to, and Antiphon Screen, which shows them the Mac's screen. "npm run package" does both.
import * as path from 'node:path';
import { createVSIX } from '@vscode/vsce';

const root = path.resolve(import.meta.dirname, '../..');

/** Where VS Code runs an extension over SSH or in a container. Those for Alpine Linux are targets of their own, and nobody has asked for them. */
const REMOTE = ['linux-x64', 'linux-arm64'];

/** @param {string} from @param {string} target @param {string} [ignoreFile] */
const make = (from, target, ignoreFile) =>
  createVSIX({ cwd: path.join(root, from), target, dependencies: false, packagePath: root, ...(ignoreFile && { ignoreFile: path.join(root, from, ignoreFile) }) });

await make('dist/vscode', 'darwin-arm64');
for (const target of REMOTE) await make('dist/vscode', target, '.vscodeignore-remote');
await make('dist/vscode-screen', 'darwin-arm64');
