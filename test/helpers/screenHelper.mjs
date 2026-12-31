#!/usr/bin/env node
// Stands in for native/screen-comments. Next to it, `answers.json` has the lines that it says to each command, `heard` gets
// what it is told, and a file `press` is the user pressing the shortcut.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';

const dir = path.dirname(fs.realpathSync(process.argv[1]));
const at = (name) => path.join(dir, name);
const write = (line) => fs.appendFileSync(at('heard'), `${line}\n`);
const say = (x) => process.stdout.write(typeof x === 'string' ? `${x}\n` : `${JSON.stringify(x)}\n`);

createInterface({ input: process.stdin })
  .on('line', (line) => {
    write(line);
    const { cmd } = JSON.parse(line);
    for (const answer of JSON.parse(fs.readFileSync(at('answers.json'), 'utf8'))[cmd] ?? []) {
      if (answer === 'exit') process.exit(1);
      say(answer);
    }
    if (cmd !== 'shortcut') return;
    setInterval(() => {
      if (!fs.existsSync(at('press'))) return;
      fs.rmSync(at('press'));
      say({ event: 'shortcut' });
    }, 10);
  })
  .on('close', () => {
    write('"end"');
    process.exit(0);
  });
