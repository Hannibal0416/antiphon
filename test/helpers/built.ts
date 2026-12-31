import * as path from 'node:path';

/** What esbuild.mjs of the extension builds, with everything that is in the package. */
export const BUILT = path.resolve('dist/vscode');

/** And its build of Antiphon Screen. */
export const BUILT_SCREEN = path.resolve('dist/vscode-screen');
