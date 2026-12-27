import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';

/** The way that keeps links and rights, and that an update needs too. */
export function zipped(app, version) {
  const zip = `dist/Antiphon-${version}-mac-arm64.zip`;
  fs.rmSync(zip, { force: true });
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip], { stdio: 'inherit' });
  console.log(zip);
  return zip;
}
