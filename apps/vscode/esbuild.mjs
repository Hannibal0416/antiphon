// Puts everything of the extension into dist/vscode/ at the top of the repository, as it is in the package. F5, the tests and
// "vsce package" all take it from there, so what you try is what is published.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = 'apps/vscode';
const OUT = 'dist/vscode';
// All paths below are from the top of the repository, also if this is started somewhere else.
process.chdir(path.resolve(import.meta.dirname, '../..'));
// Only now, because esbuild remembers the folder in which it was loaded.
const esbuild = await import('esbuild');

const watch = process.argv.includes('--watch');
const isPackage = process.argv.includes('--public');
/** The version for others can't use a Claude plan; see libs/core/src/agents/claude/apiKey.ts. ANTIPHON_OWN=1 packages one for yourself. */
const isPublic = isPackage && !process.env.ANTIPHON_OWN;

fs.mkdirSync(`${OUT}/dist`, { recursive: true });
/** Everything that belongs there. */
const kept = new Set();

/** The helper that speaks and listens at the same time. Without it, the mic is closed while Claude speaks. */
function buildVoiceIO() {
  const from = 'native/voice-io.swift';
  // Compiled outside that folder, for every app and for the tests.
  const to = 'dist/voice-io';
  if (process.platform !== 'darwin') return;
  if (!fs.existsSync(to) || fs.statSync(to).mtimeMs <= fs.statSync(from).mtimeMs) {
    try {
      execFileSync('swiftc', ['-O', '-swift-version', '5', '-o', to, from], { stdio: 'inherit' });
    } catch {
      console.warn('Could not build native/voice-io.swift (needs: xcode-select --install). You will not be able to talk over Claude.');
    }
  }
  if (!fs.existsSync(to)) return;
  const shipped = `${OUT}/dist/voice-io`;
  if (!fs.existsSync(shipped) || !fs.readFileSync(shipped).equals(fs.readFileSync(to))) {
    // A new file, not other content in the old one, which a window that was started with F5 may be running.
    fs.rmSync(shipped, { force: true });
    fs.copyFileSync(to, shipped);
  }
  kept.add(shipped);
}
buildVoiceIO();

// Anthropic's Agent SDK, for F5. It must not be in the package; see libs/core/src/agents/claude/sdk.ts.
if (!isPackage) {
  const link = `${OUT}/node_modules/@anthropic-ai/claude-agent-sdk`;
  fs.mkdirSync(path.dirname(link), { recursive: true });
  // Where Node finds it, because a Git worktree uses the node_modules of the project around it.
  const sdk = path.dirname(fileURLToPath(import.meta.resolve('@anthropic-ai/claude-agent-sdk')));
  if (!fs.lstatSync(link, { throwIfNoEntry: false }) || fs.readlinkSync(link) !== sdk) {
    fs.rmSync(link, { force: true });
    try {
      fs.symlinkSync(sdk, link, 'dir');
    } catch (err) {
      // Another build at the same time was faster.
      if (err.code !== 'EEXIST') throw err;
    }
  }
  kept.add(link);
}

/** Such as the .DS_Store that Finder leaves in a folder. */
const isHidden = (file) => path.basename(file).startsWith('.') && file !== `${APP}/.vscodeignore`;
/** Files that go into the package as they are, in the same folders as below `from`. */
const copied = (from, files) =>
  esbuild.context({
    entryPoints: files.map((f) => path.posix.join(from, f)),
    outbase: from,
    outdir: OUT,
    plugins: [
      {
        name: 'as it is',
        setup(build) {
          build.onLoad({ filter: /./ }, ({ path }) => ({ contents: fs.readFileSync(path), loader: 'copy' }));
          // They match the patterns too, but esbuild gives them another name, such as media.DS_Store, which vsce would then take.
          build.onEnd(({ metafile }) => {
            for (const [file, { inputs }] of Object.entries(metafile?.outputs ?? {})) if (Object.keys(inputs).some(isHidden)) fs.rmSync(file, { force: true });
          });
        },
      },
    ],
    metafile: true,
    logLevel: 'warning',
  });
/** Only if that look is still there. */
const map3d = 'libs/ui/src/hub/looks/map3d/scene.ts';

const all = await Promise.all([
  copied(APP, ['package.json', '.vscodeignore', 'media/*']),
  // What every app needs, and the pages that the README and the Marketplace link to. docs/tla/ is only for whoever changes the remote chat.
  copied('.', ['README.md', 'CHANGELOG.md', 'LICENSE', 'docs/*', 'docs/images/*', 'helpers/**/*', 'ready-made/**/*']),
  // The two pages: the panel, and the hub with its settings. The 3D map is loaded only if it is chosen.
  esbuild.context({
    entryPoints: { panel: 'libs/ui/src/main.ts', hub: 'libs/ui/src/hub/main.ts', ...(fs.existsSync(map3d) && { map3d }) },
    bundle: true,
    minify: true,
    outdir: `${OUT}/dist`,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    metafile: true,
    logLevel: 'info',
  }),
  // The styles as they are, so that the package needs no other folder of the pages.
  esbuild.context({
    entryPoints: ['libs/ui/styles/*.css'],
    loader: { '.css': 'copy' },
    outdir: `${OUT}/dist/styles`,
    metafile: true,
    logLevel: 'info',
  }),
  esbuild.context({
    entryPoints: [`${APP}/src/extension.ts`],
    bundle: true,
    outfile: `${OUT}/dist/extension.js`,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: true,
    define: { ANTIPHON_PUBLIC: String(isPublic) },
    // The Agent SDK is only loaded when Claude is used; see libs/core/src/agents/claude/sdk.ts.
    external: ['vscode'],
    metafile: true,
    logLevel: 'info',
  }),
]);
const built = await Promise.allSettled(all.map((c) => c.rebuild()));
const failed = built.find((b) => b.status === 'rejected');
// esbuild has already shown what is wrong. When watching, it goes on once that is repaired.
if (failed && !watch) throw failed.reason;
for (const { value } of built) for (const file of Object.keys(value?.metafile.outputs ?? {})) kept.add(file);
// What was deleted since the last build, and the Agent SDK before packaging. The folder isn't emptied first, because a window that
// was started with F5 may be using its helpers.
function clean(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = `${dir}/${e.name}`;
    // A link counts as a file here. Node's own "recursive" would follow the one above, and this would then empty the real node_modules.
    if (e.isDirectory()) clean(file);
    else if (!kept.has(file)) fs.rmSync(file, { force: true });
  }
}
if (!failed) clean(OUT);
await Promise.all(all.map((c) => (watch ? c.watch() : c.dispose())));
