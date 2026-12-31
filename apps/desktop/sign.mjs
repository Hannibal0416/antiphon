// Signs an app that package.mjs has made, has Apple check it, and makes a zip of it again. It needs a Mac with the
// certificate "Developer ID Application" in its keychain, and a key for App Store Connect in the environment:
// APPLE_API_KEY (the path of the .p8 file), APPLE_API_KEY_ID and APPLE_API_ISSUER.
//   node apps/desktop/sign.mjs dist/Antiphon-darwin-arm64/Antiphon.app
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { notarize } from '@electron/notarize';
import { sign } from '@electron/osx-sign';
import { zipped } from './zip.mjs';

const app = path.resolve(process.argv[2] ?? 'dist/Antiphon-darwin-arm64/Antiphon.app');
process.chdir(path.resolve(import.meta.dirname, '../..'));
const { APPLE_API_KEY: appleApiKey, APPLE_API_KEY_ID: appleApiKeyId, APPLE_API_ISSUER: appleApiIssuer, MAC_KEYCHAIN: keychain } = process.env;
if (!appleApiKey || !appleApiKeyId || !appleApiIssuer) throw new Error('APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER are needed');

// The programs that ship in the app's own folder, which have to be signed for Apple to take it.
const PROGRAMS = ['voice-io', 'screen-comments', 'pty.node', 'spawn-helper'];

// The app only looks for a newer one if it can take it, and it takes only what the same developer has signed.
const about = path.join(app, 'Contents/Resources/app/package.json');
fs.writeFileSync(about, JSON.stringify({ ...JSON.parse(fs.readFileSync(about, 'utf8')), isSigned: true }, null, 2));

await sign({
  app,
  platform: 'darwin',
  type: 'distribution',
  ...(keychain && { keychain }),
  // Only programs. A signature for a text or a font would be kept next to it, where a zip can lose it.
  ignore: (file) => file.includes('/Contents/Resources/app/') && !PROGRAMS.includes(path.basename(file)),
  // The same for the helpers of Electron and for voice-io, which can be the one that listens. The one for comments on the screen needs none.
  optionsForFile: (file) => ({ hardenedRuntime: true, entitlements: `apps/desktop/${path.basename(file) === 'screen-comments' ? 'noEntitlements' : 'entitlements'}.plist` }),
});
await notarize({ appPath: app, appleApiKey, appleApiKeyId, appleApiIssuer });

// What the Mac of somebody else will ask.
execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' });
execFileSync('spctl', ['--assess', '--type', 'execute', '--verbose=2', app], { stdio: 'inherit' });
zipped(app, JSON.parse(fs.readFileSync(about, 'utf8')).version);
