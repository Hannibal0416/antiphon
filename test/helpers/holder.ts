import * as fs from 'node:fs';
import * as path from 'node:path';
import { Holds } from '@antiphon/core/together/holds';

/** How often each program takes it. */
export const ROUNDS = 300;

/** A program that takes a conversation again and again, for the test that several of them do. */
if (process.env.HOLDS) {
  const [dir, busy, name] = JSON.parse(process.env.HOLDS) as string[];
  const holds = new Holds(path.join(dir, 'chats'), name, () => true);
  let n = 0;
  const go = () => {
    for (const end = Date.now() + 5; Date.now() < end;) {
      if (!holds.take('s')) continue;
      // Fails if another one is in here too.
      fs.mkdirSync(busy);
      fs.rmdirSync(busy);
      holds.free('s');
      if (++n === ROUNDS) return process.send!(n, () => process.exit(0));
    }
    return setImmediate(go);
  };
  go();
}
