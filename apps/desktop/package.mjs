// Makes the app for others: dist/Antiphon-darwin-arm64/Antiphon.app, and a zip of it. "npm run package:desktop" starts it.
// It isn't signed for others yet: sign.mjs does that, with a certificate of Apple.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { packager } from '@electron/packager';
import { icns } from './icns.mjs';
import { zipped } from './zip.mjs';

process.chdir(path.resolve(import.meta.dirname, '../..'));
const FROM = 'dist/desktop-public';
const { version } = JSON.parse(fs.readFileSync('apps/desktop/package.json', 'utf8'));
const { devDependencies } = JSON.parse(fs.readFileSync('package.json', 'utf8'));

execFileSync(process.execPath, ['apps/desktop/esbuild.mjs', '--public'], { stdio: 'inherit' });
fs.writeFileSync('dist/icon.icns', icns(fs.readFileSync('apps/desktop/media/icon.png')));

const [out] = await packager({
  dir: FROM,
  out: 'dist',
  overwrite: true,
  platform: 'darwin',
  arch: 'arm64',
  electronVersion: devDependencies.electron,
  name: 'Antiphon',
  appBundleId: 'io.github.hannibal0416.antiphon',
  appVersion: version,
  buildVersion: version,
  appCategoryType: 'public.app-category.developer-tools',
  icon: 'dist/icon.icns',
  // Agents start files of it, such as helpers/, and can't look into an archive.
  asar: false,
  // The build has put everything there that belongs in it.
  prune: false,
  ignore: [/\.map$/],
  usageDescription: { Microphone: 'You talk to your agents. What you say is turned into text on this Mac.' },
  extendInfo: {
    // Whatever a release says about itself, the updater never puts an older app in place.
    ElectronSquirrelPreventDowngrades: true,
    // A folder that is dropped on the Dock opens as a project.
    CFBundleDocumentTypes: [{ CFBundleTypeName: 'Folder', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.folder'] }],
  },
});
const app = path.join(out, 'Antiphon.app');
// What Electron and Chromium are made of. The packager leaves them next to the app, where nobody would get them.
fs.mkdirSync(path.join(app, 'Contents/Resources/licenses'));
fs.copyFileSync(path.join(out, 'LICENSE'), path.join(app, 'Contents/Resources/licenses/electron.txt'));
fs.copyFileSync(path.join(out, 'LICENSES.chromium.html'), path.join(app, 'Contents/Resources/licenses/chromium.html'));
console.log(app);

if (process.platform === 'darwin') {
  // Apple silicon starts nothing without any signature. This one is only for the Mac that made it.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  zipped(app, version);
}
