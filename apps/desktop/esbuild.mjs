// Puts everything of the desktop app into dist/desktop/ at the top of the repository. "npm run desktop" starts it from there.
import * as fs from 'node:fs';
import { buildApp, copied, forNode, HELPERS, pages, phonePage } from '../../scripts/appBuild.mjs';

const APP = 'apps/desktop';
// For others: package.mjs makes an app of it. Then Claude needs a key, and the Agent SDK is loaded when it is used.
const isPackage = process.argv.includes('--public');
/** ANTIPHON_OWN=1 packages one for yourself, which takes your Claude plan too. */
const isPublic = isPackage && !process.env.ANTIPHON_OWN;
// Next to the other one, which may be open.
const OUT = isPackage ? 'dist/desktop-public' : 'dist/desktop';

/** The settings of the extension, which the app has too. Its own page shows them, as VS Code's does. */
const settings = {
  entryPoints: { settings: 'apps/vscode/package.json' },
  outdir: `${OUT}/dist`,
  plugins: [
    {
      name: 'only the settings',
      setup(build) {
        build.onLoad({ filter: /package\.json$/ }, ({ path }) => {
          const { contributes } = JSON.parse(fs.readFileSync(path, 'utf8'));
          return { contents: JSON.stringify({ contributes: { configuration: contributes.configuration } }), loader: 'copy' };
        });
      },
    },
  ],
  logLevel: 'warning',
};

await buildApp({
  out: OUT,
  watch: process.argv.includes('--watch'),
  isPackage,
  parts: [
    copied(OUT, APP, ['package.json']),
    copied(OUT, 'apps/vscode', ['media/logo.png']),
    copied(OUT, '.', ['LICENSE', ...HELPERS]),
    settings,
    ...pages(OUT, { desk: 'libs/ui/src/desk/main.ts', own: 'libs/ui/src/desk/own.ts' }),
    ...phonePage(OUT),
    { entryPoints: [`${APP}/styles/**/*`], outbase: `${APP}/styles`, loader: { '.css': 'copy', '.woff2': 'copy', '.ttf': 'copy', '.txt': 'copy' }, outdir: `${OUT}/dist/styles`, logLevel: 'warning' },
    // The road of the two walks, which Home in VS Code has too.
    { entryPoints: ['libs/ui/src/road/road.css'], loader: { '.css': 'copy' }, outdir: `${OUT}/dist/styles`, logLevel: 'warning' },
    // What the terminal pane needs: its styles, and the licenses of what it is made with.
    {
      ...copied(`${OUT}/dist`, 'node_modules', []),
      entryPoints: {
        'styles/xterm': 'node_modules/@xterm/xterm/css/xterm.css',
        'xterm-LICENSE.txt': 'node_modules/@xterm/xterm/LICENSE',
        'xterm-addon-fit-LICENSE.txt': 'node_modules/@xterm/addon-fit/LICENSE',
        'xterm-addon-unicode11-LICENSE.txt': 'node_modules/@xterm/addon-unicode11/LICENSE',
        'node-pty-LICENSE.txt': 'node_modules/node-pty/LICENSE',
      },
    },
    // The native part of node-pty, where its bundled code looks for it, next to engine.js.
    copied(`${OUT}/dist`, 'node_modules/node-pty', ['prebuilds/darwin-arm64/pty.node', 'prebuilds/darwin-arm64/spawn-helper']),
    // The Agent SDK is only loaded when Claude is used; see libs/core/src/agents/claude/sdk.ts.
    forNode({
      isPublic,
      entryPoints: {
        main: `${APP}/src/main/main.ts`,
        engine: `${APP}/src/engine/main.ts`,
        ears: `${APP}/src/engine/earsMain.ts`,
        preload: `${APP}/src/preload.ts`,
        sealedPreload: `${APP}/src/sealedPreload.ts`,
      },
      outdir: `${OUT}/dist`,
      target: 'node24',
      external: ['electron'],
    }),
  ],
});
// npm brings it without the right to run it.
fs.chmodSync(`${OUT}/dist/prebuilds/darwin-arm64/spawn-helper`, 0o755);
