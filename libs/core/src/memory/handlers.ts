import type { Handlers } from '@antiphon/shared/hub/messages';
import { MEMORY_LIMITS, type About, type MemoryApi, type SharedNotes } from '@antiphon/shared/memory/api';
import { AssistantStore } from '../assistants/store';
import type { HubContext } from '../hub/context';
import { errMessage } from '../util';
import { plainNote } from './notes';

const ABOUT: readonly About[] = ['user', 'project'];
const known = (about: About): About => {
  if (!ABOUT.includes(about)) throw new Error('choose what it is about');
  return about;
};

/** The shared memory on the Assistants page. */
export function memoryHandlers(ctx: HubContext): Handlers<MemoryApi> {
  const notes = () => ctx.memory.notes;
  const read = (about: About): SharedNotes => {
    const limit = MEMORY_LIMITS[about];
    try {
      return { about, limit, text: notes().read(about) };
    } catch (err) {
      return { about, limit, text: '', problem: errMessage(err) };
    }
  };
  return {
    'memory.read': () => ({ on: ctx.memory.isOn(), lists: ABOUT.filter((a) => a === 'user' || notes().hasProject).map(read) }),
    'memory.save': ({ about, text, before }) => {
      notes().save(known(about), text, before);
      ctx.changed('assistants');
    },
    'memory.move': ({ assistant, notes: moved }) => {
      const store = new AssistantStore(ctx.cwd());
      const there = new Set(store.get(assistant).memory.split('\n').map(plainNote));
      if (!moved.every((m) => plainNote(m.note) && there.has(plainNote(m.note)))) throw new Error('its notes changed in the meantime. Try again');
      // First here, so a note is never nowhere.
      notes().addAll(moved.map((m) => ({ note: m.note, about: known(m.about) })));
      store.forget(
        assistant,
        moved.map((m) => m.note),
      );
      ctx.changed('assistants');
    },
  };
}
