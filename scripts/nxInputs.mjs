// What the results that Nx keeps depend on besides the files of the project. nx.json runs this before each check.
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';

// npm's own list of what is really installed, which package-lock.json doesn't say: after a pull without "npm install"
// the old packages are still there. It is next to Nx, because a Git worktree uses the node_modules of the project around it.
const nx = path.dirname(createRequire(import.meta.url).resolve('nx/package.json'));
const installed = path.join(nx, '../.package-lock.json');
console.log(process.version, process.platform, createHash('sha256').update(fs.readFileSync(installed)).digest('hex'));
