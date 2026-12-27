import * as esbuild from 'esbuild';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';

/** The helper that speaks and listens at the same time. Without it, the mic is closed while Claude speaks. */
function buildVoiceIO() {
  const from = 'native/voice-io.swift';
  const to = 'dist/voice-io';
  if (process.platform !== 'darwin') return;
  if (fs.existsSync(to) && fs.statSync(to).mtimeMs > fs.statSync(from).mtimeMs) return;
  fs.mkdirSync('dist', { recursive: true });
  try {
    execFileSync('swiftc', ['-O', '-swift-version', '5', '-o', to, from], { stdio: 'inherit' });
  } catch {
    console.warn('Could not build native/voice-io.swift (needs: xcode-select --install). You will not be able to talk over Claude.');
  }
}
buildVoiceIO();

const watch = process.argv.includes('--watch');
/** The version for others can't use a Claude plan; see libs/core/src/agents/claude/apiKey.ts. ANTIPHON_OWN=1 packages one for yourself. */
const isPublic = process.argv.includes('--public') && !process.env.ANTIPHON_OWN;
// Only if that look is still there.
const map3d = 'libs/ui/src/hub/looks/map3d/scene.ts';
if (!fs.existsSync(map3d)) fs.rmSync('dist/map3d.js', { force: true });
// The two pages: the panel, and the hub with its settings. The 3D map is loaded only if it is chosen.
const panel = await esbuild.context({
  entryPoints: { panel: 'libs/ui/src/main.ts', hub: 'libs/ui/src/hub/main.ts', ...(fs.existsSync(map3d) && { map3d }) },
  bundle: true,
  minify: true,
  outdir: 'dist',
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  logLevel: 'info',
});
// Without those that were deleted since the last build.
fs.rmSync('dist/styles', { recursive: true, force: true });
// The styles as they are, so that the package needs no other folder of the pages.
const styles = await esbuild.context({
  entryPoints: ['libs/ui/styles/*.css'],
  loader: { '.css': 'copy' },
  outdir: 'dist/styles',
  logLevel: 'info',
});
const ctx = await esbuild.context({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'dist/extension.js',
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: true,
  define: { ANTIPHON_PUBLIC: String(isPublic) },
  // The Agent SDK is only loaded when Claude is used; see libs/core/src/agents/claude/sdk.ts.
  external: ['vscode'],
  logLevel: 'info',
});
if (watch) {
  await Promise.all([ctx.watch(), panel.watch(), styles.watch()]);
} else {
  await Promise.all([ctx.rebuild(), panel.rebuild(), styles.rebuild()]);
  await Promise.all([ctx.dispose(), panel.dispose(), styles.dispose()]);
}
