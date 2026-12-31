// What every app needs in its build: the helpers for the Mac, the link to the Agent SDK, the files that agents start or read, the pages,
// and leaving nothing behind from the build before. The build of an app, such as apps/vscode/esbuild.mjs, says where all of it goes.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

// All paths are from the top of the repository, also if the build is started somewhere else.
process.chdir(path.resolve(import.meta.dirname, '..'));
// Only now, because esbuild remembers the folder in which it was loaded.
const esbuild = await import('esbuild');

/** The small programs for the Mac, by their code, and what the user misses without one. */
const NATIVE = {
  // Speaks and listens at the same time. Without it, the mic is closed while the agent speaks.
  'voice-io': { from: ['native/voice-io.swift'], missing: 'You will not be able to talk over Claude.' },
  // Takes pictures in the way that macOS 14 brought. On an older one it starts all the same, to say so.
  'screen-comments': { from: 'native/screen-comments', flags: ['-target', 'arm64-apple-macos13.0'], missing: 'You will not be able to comment on the screen.' },
};

function nativeHelpers(out, names) {
  if (process.platform !== 'darwin') return [];
  return names.flatMap((name) => nativeHelper(out, name, NATIVE[name]));
}

function nativeHelper(out, name, { from, flags = [], missing }) {
  const code = Array.isArray(from) ? from : filesIn(from);
  if (!code.length) return [];
  // Compiled outside of the app's folder, for every app and for the tests.
  const to = `dist/${name}`;
  if (!fs.existsSync(to) || code.some((f) => fs.statSync(to).mtimeMs <= fs.statSync(f).mtimeMs)) {
    try {
      execFileSync('swiftc', ['-O', '-swift-version', '5', ...flags, '-o', to, ...code], { stdio: 'inherit' });
    } catch {
      console.warn(`Could not build ${name} from native/ (needs: xcode-select --install). ${missing}`);
    }
  }
  if (!fs.existsSync(to)) return [];
  const shipped = `${out}/dist/${name}`;
  if (!fs.existsSync(shipped) || !fs.readFileSync(shipped).equals(fs.readFileSync(to))) {
    // A new file, not other content in the old one, which a window may be running.
    fs.rmSync(shipped, { force: true });
    fs.copyFileSync(to, shipped);
  }
  return [shipped];
}

function filesIn(folder) {
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).filter((f) => f.endsWith('.swift')).sort().map((f) => `${folder}/${f}`); // prettier-ignore
}

/** Anthropic's Agent SDK, to try the app from this folder. It must never be in a package; see libs/core/src/agents/claude/sdk.ts. */
function agentSdk(out) {
  const link = `${out}/node_modules/@anthropic-ai/claude-agent-sdk`;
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
  return [link];
}

/** Such as the .DS_Store that Finder leaves in a folder. The app says in `allowed` which hidden files it wants. */
const isHidden = (file, allowed) => path.basename(file).startsWith('.') && !allowed.includes(file);

/** Files that go into the app as they are, in the same folders as below `from`. */
export const copied = (out, from, files, allowed = []) => ({
  entryPoints: files.map((f) => path.posix.join(from, f)),
  outbase: from,
  outdir: out,
  plugins: [
    {
      name: 'as it is',
      setup(build) {
        build.onLoad({ filter: /./ }, ({ path }) => ({ contents: fs.readFileSync(path), loader: 'copy' }));
        // They match the patterns too, but esbuild gives them another name, such as media.DS_Store, which would then be in the package.
        build.onEnd(({ metafile }) => {
          for (const [file, { inputs }] of Object.entries(metafile?.outputs ?? {})) if (Object.keys(inputs).some((f) => isHidden(f, allowed))) fs.rmSync(file, { force: true });
        });
      },
    },
  ],
  logLevel: 'warning',
});

/** What agents start or read, and what the user can take over as a beginning. */
export const HELPERS = ['helpers/**/*', 'ready-made/**/*'];

const map3d = 'libs/ui/src/hub/looks/map3d/scene.ts';
const blocks = 'libs/ui/src/hub/workflows/blocks/scene.ts';

/** The pages of ui with their styles, and what else of ui the app shows itself. */
export const pages = (out, more = {}) => [
  // The two pages: the panel, and the hub with its settings. The 3D map and the blocks are loaded only if they are chosen, and the map is only there if that look still is.
  {
    entryPoints: { panel: 'libs/ui/src/main.ts', hub: 'libs/ui/src/hub/main.ts', ...(fs.existsSync(blocks) && { blocks }), ...(fs.existsSync(map3d) && { map3d }), ...more },
    bundle: true,
    minify: true,
    outdir: `${out}/dist`,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    logLevel: 'info',
  },
  // The styles as they are, so that the package needs no other folder of the pages.
  { entryPoints: ['libs/ui/styles/*.css'], loader: { '.css': 'copy' }, outdir: `${out}/dist/styles`, logLevel: 'info' },
  // Blockly's license asks for a copy of it with each app.
  ...(fs.existsSync(blocks) ? [{ ...copied(`${out}/dist`, 'node_modules/blockly', []), entryPoints: { 'blockly-LICENSE.txt': 'node_modules/blockly/LICENSE' } }] : []),
];

/** The page for the user's phone, which the app shows from `dist/phone/`. */
export const phonePage = (out) => [
  {
    entryPoints: { phone: 'apps/phone/src/main.ts', sw: 'apps/phone/src/worker.ts' },
    bundle: true,
    minify: true,
    outdir: `${out}/dist/phone`,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    logLevel: 'info',
  },
  copied(`${out}/dist/phone`, 'apps/phone/static', ['*']),
  // It looks like the desktop app. The door serves only plain names, so the fonts are next to it.
  {
    entryPoints: ['apps/phone/styles/theme.css', 'apps/phone/styles/phone.css'],
    bundle: true,
    minify: true,
    loader: { '.woff2': 'file' },
    assetNames: '[name]',
    outdir: `${out}/dist/phone`,
    logLevel: 'info',
  },
  copied(`${out}/dist/phone`, 'apps/desktop/styles/fonts', ['BricolageGrotesque-LICENSE.txt', 'DelaGothicOne-LICENSE.txt']),
];

/** Code that runs in Node. The app has to say whether it is for others, who can't use a Claude plan; see libs/core/src/agents/claude/apiKey.ts. */
export const forNode = ({ isPublic, ...o }) => {
  if (typeof isPublic !== 'boolean') throw new Error('say whether this build is for others');
  return { bundle: true, platform: 'node', format: 'cjs', sourcemap: true, define: { ANTIPHON_PUBLIC: String(isPublic) }, logLevel: 'info', ...o };
};

/**
 * Builds all of it into `out`, and deletes what else is there. `isPackage`: for a package, without the Agent SDK. The folder
 * isn't emptied first, because a window that was started from it may be using its helpers. `natives`: the programs for the Mac
 * that it needs. `usesAgents`: whether it starts any.
 */
export async function buildApp({ out, watch = false, isPackage, parts, natives = Object.keys(NATIVE), usesAgents = true }) {
  fs.mkdirSync(`${out}/dist`, { recursive: true });
  /** Everything that belongs there. */
  const kept = new Set([...nativeHelpers(out, natives), ...(isPackage || !usesAgents ? [] : agentSdk(out))]);
  const all = await Promise.all(parts.map((part) => esbuild.context({ ...part, metafile: true })));
  const built = await Promise.allSettled(all.map((c) => c.rebuild()));
  const failed = built.find((b) => b.status === 'rejected');
  // esbuild has already shown what is wrong. When watching, it goes on once that is repaired.
  if (failed && !watch) throw failed.reason;
  for (const { value } of built) for (const file of Object.keys(value?.metafile.outputs ?? {})) kept.add(file);
  if (!failed) clean(out, kept);
  await Promise.all(all.map((c) => (watch ? c.watch() : c.dispose())));
}

function clean(dir, kept) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = `${dir}/${e.name}`;
    // A link counts as a file here. Node's own "recursive" would follow the one to the Agent SDK, and this would then empty the real node_modules.
    if (e.isDirectory()) clean(file, kept);
    else if (!kept.has(file)) fs.rmSync(file, { force: true });
  }
}
