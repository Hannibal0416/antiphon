// Puts everything of the desktop app into dist/desktop/ at the top of the repository. "npm run desktop" starts it from there.
import * as fs from 'node:fs';
import { buildApp, copied, forNode, HELPERS, pages } from '../../scripts/appBuild.mjs';

const APP = 'apps/desktop';
const OUT = 'dist/desktop';
// Pull request 9 of the plan makes a package for others. Until then it is only for whoever builds it.
const isPublic = false;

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
  isPackage: false,
  parts: [
    copied(OUT, APP, ['package.json']),
    copied(OUT, 'apps/vscode', ['media/logo.png']),
    copied(OUT, '.', ['LICENSE', ...HELPERS]),
    settings,
    ...pages(OUT, { desk: 'libs/ui/src/desk/main.ts' }),
    { entryPoints: [`${APP}/styles/**/*`], outbase: `${APP}/styles`, loader: { '.css': 'copy', '.woff2': 'copy', '.txt': 'copy' }, outdir: `${OUT}/dist/styles`, logLevel: 'warning' },
    // The Agent SDK is only loaded when Claude is used; see libs/core/src/agents/claude/sdk.ts.
    forNode({
      isPublic,
      entryPoints: { main: `${APP}/src/main/main.ts`, engine: `${APP}/src/engine/main.ts`, preload: `${APP}/src/preload.ts` },
      outdir: `${OUT}/dist`,
      target: 'node24',
      external: ['electron'],
    }),
  ],
});
