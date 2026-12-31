// Puts the second extension, Antiphon Screen, into dist/vscode-screen/ as it is in its package. It runs on the user's Mac while
// Antiphon runs on the computer that VS Code is connected to; see libs/core/src/screen/far/messages.ts.
import * as fs from 'node:fs';
import { buildApp, copied, forNode } from '../../../scripts/appBuild.mjs';

const APP = 'apps/vscode';
const OUT = 'dist/vscode-screen';
const isPackage = process.argv.includes('--public');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Both extensions are published together, so they have the same version. */
const manifest = {
  entryPoints: { package: `${APP}/screen/package.json` },
  outdir: OUT,
  plugins: [
    {
      name: 'the version of Antiphon',
      setup(build) {
        build.onLoad({ filter: /package\.json$/ }, ({ path }) => ({ contents: JSON.stringify({ ...read(path), version: read(`${APP}/package.json`).version }, null, 2), loader: 'copy' }));
      },
    },
  ],
  logLevel: 'warning',
};

await buildApp({
  out: OUT,
  watch: process.argv.includes('--watch'),
  isPackage,
  natives: ['screen-comments'],
  usesAgents: false,
  parts: [
    manifest,
    copied(OUT, `${APP}/screen`, ['README.md', '.vscodeignore'], [`${APP}/screen/.vscodeignore`]),
    copied(OUT, APP, ['media/logo.png']),
    copied(OUT, '.', ['LICENSE']),
    forNode({ isPublic: isPackage && !process.env.ANTIPHON_OWN, entryPoints: [`${APP}/src/screen/extension.ts`], outfile: `${OUT}/dist/extension.js`, target: 'node20', external: ['vscode'] }),
  ],
});
