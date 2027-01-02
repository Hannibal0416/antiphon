#!/usr/bin/env node
// Stands in for native/screen-comments. Next to it, `answers.json` has the lines that it says to each command, `heard` gets
// what it is told, and `later` has lines that it says when the file appears.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';

const dir = path.dirname(fs.realpathSync(process.argv[1]));
const at = (name) => path.join(dir, name);
const write = (line) => fs.appendFileSync(at('heard'), `${line}\n`);
const say = (x) => process.stdout.write(typeof x === 'string' ? `${x}\n` : `${JSON.stringify(x)}\n`);

// One that only freezes the screen must not take what is meant for another.
let stays = false;
setInterval(() => {
  if (!stays || !fs.existsSync(at('later'))) return;
  const lines = JSON.parse(fs.readFileSync(at('later'), 'utf8'));
  fs.rmSync(at('later'));
  lines.forEach(say);
}, 10);

createInterface({ input: process.stdin })
  .on('line', (line) => {
    write(line);
    const { cmd } = JSON.parse(line);
    const answers = JSON.parse(fs.readFileSync(at('answers.json'), 'utf8'))[cmd] ?? [];
    // Without an end of it, the user is still writing on the frozen screen, or has pictures that wait.
    stays ||= cmd === 'shortcut' || cmd === 'live' || (cmd === 'freeze' && !answers.some((a) => a.event === 'done' || a.event === 'cancelled'));
    for (const answer of answers) {
      if (answer === 'exit') process.exit(1);
      say(answer);
    }
  })
  .on('close', () => {
    write('"end"');
    process.exit(0);
  });
