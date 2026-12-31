import { sharedDir } from '../live/files';
import { LiveRegistry, type LiveWindow } from '../live/registry';
import { wishAt } from '../together/door';
import { errMessage } from '../util';

/**
 * The windows on this Mac whose project is on another computer, see `far/`. Antiphon runs over there, so only Antiphon
 * Screen can write them down here. They are apart from the others, because they have no chats, and take no messages.
 */
export const farWindowsDir = (): string => sharedDir('live', 'far');

const NOTHING = { folder: '', project: '', chats: [], runs: [], asks: [], assistants: [], schedules: [] };

/** One of those windows, for the others. */
export const farWindow = (me: { id: string; app: string; door: string }, used: () => number): LiveRegistry => new LiveRegistry(farWindowsDir(), me, () => ({ ...NOTHING, used: used() }));

/** Reads them, without being one. */
export const farWindows = (id: string): LiveWindow[] => new LiveRegistry(farWindowsDir(), { id, app: '' }, () => NOTHING).others();

/** Reads the windows of this Mac, for one that isn't among them. */
export const nearWindows = (id: string): LiveWindow[] => new LiveRegistry(sharedDir('live'), { id, app: '' }, () => NOTHING).others();

/**
 * The shortcut was pressed, in whatever app. The comments are for the window that the user was in last: another one is asked
 * for them, and this one does it with `mine`. If one can't, the one before it is asked. False if none could.
 */
export async function commentInLast(o: { me: string; windows: LiveWindow[]; mine(): void | Promise<void>; debug(text: string): void }): Promise<boolean> {
  const windows = o.windows.filter((w) => w.door).sort((a, b) => (b.used ?? 0) - (a.used ?? 0));
  for (const w of windows) {
    try {
      if (w.id === o.me) await o.mine();
      else await wishAt(w.door!, { do: 'comment' });
      return true;
    } catch (err) {
      // It is just closing, or from before an update. The next one was used before it.
      o.debug(`Comments on the screen: the window of ${w.project || 'no folder'} was used last, but ${errMessage(err)}`);
    }
  }
  // It isn't among them, as when it could not write its file.
  if (windows.some((w) => w.id === o.me)) return false;
  await o.mine();
  return true;
}
