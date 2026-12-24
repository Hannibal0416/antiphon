import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const MAX = 2000;
const file = () => path.join(process.env.ANTIPHON_CACHE || path.join(os.homedir(), '.cache', 'antiphon'), 'helper-sessions.json');

function all(): string[] {
  try {
    const ids = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Nobody talked in it, so it shouldn't be offered among the user's conversations. */
export function rememberHelper(id: string): void {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify([...all(), id].slice(-MAX)));
  } catch {
    // Then it is listed, which does no harm.
  }
}

export const isHelper = (id: string): boolean => all().includes(id);
