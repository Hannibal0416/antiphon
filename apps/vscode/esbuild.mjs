// Puts everything of the extension into dist/vscode/ at the top of the repository, as it is in the package. F5, the tests and
// "vsce package" all take it from there, so what you try is what is published. scripts/appBuild.mjs has what the desktop app needs too.
import { buildApp, copied, forNode, HELPERS, pages, phonePage } from '../../scripts/appBuild.mjs';
import { manifestFiles } from './nls.mjs';

const APP = 'apps/vscode';
const OUT = 'dist/vscode';
const isPackage = process.argv.includes('--public');
/** ANTIPHON_OWN=1 packages one for yourself. */
const isPublic = isPackage && !process.env.ANTIPHON_OWN;

await buildApp({
  out: OUT,
  watch: process.argv.includes('--watch'),
  isPackage,
  parts: [
    copied(OUT, APP, ['.vscodeignore', '.vscodeignore-remote', 'media/*'], [`${APP}/.vscodeignore`, `${APP}/.vscodeignore-remote`]),
    manifestFiles(OUT, APP),
    // Also the pages that the README and the Marketplace link to. docs/tla/ is only for whoever changes the remote chat.
    copied(OUT, '.', ['README.md', 'CHANGELOG.md', 'LICENSE', 'docs/*', 'docs/images/*', ...HELPERS]),
    ...pages(OUT, { comments: 'libs/ui/src/comments/main.ts' }),
    ...phonePage(OUT),
    // The Agent SDK is only loaded when Claude is used; see libs/core/src/agents/claude/sdk.ts.
    forNode({ isPublic, entryPoints: [`${APP}/src/extension.ts`], outfile: `${OUT}/dist/extension.js`, target: 'node20', external: ['vscode'] }),
  ],
});
