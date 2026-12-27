import type { DeskChat, DeskProject, DeskState } from '@antiphon/shared/desk/messages';

export const EMPTY: DeskState = { projects: [], recent: [], nearby: [], projectsFolder: '', agents: [], layout: 'side', style: { style: 'choirs', colors: 'paper', calm: false, scene: 'auto' } };

export interface Place {
  project: DeskProject;
  chat: DeskChat;
}

/** All chats, in the order of the list. */
export const chatsOf = (s: DeskState): Place[] => s.projects.flatMap((project) => project.chats.map((chat) => ({ project, chat })));

export const projectOf = (s: DeskState): DeskProject | undefined => s.projects.find((p) => p.id === s.front?.project);

export const chatOf = (s: DeskState): Place | undefined => {
  const project = projectOf(s);
  const chat = project?.chats.find((c) => c.id === s.front?.page);
  return project && chat && { project, chat };
};

/** The one `by` steps further in the list, which goes round. */
export function stepped(s: DeskState, by: 1 | -1): Place | undefined {
  const all = chatsOf(s);
  const here = chatOf(s);
  const at = all.findIndex((p) => p.chat === here?.chat);
  if (at < 0) return by > 0 ? all[0] : all.at(-1);
  return all[(at + by + all.length) % all.length];
}

/** The next one that waits for the user, after the one in front. */
export function nextWaiting(s: DeskState): Place | undefined {
  const all = chatsOf(s);
  const at = all.findIndex((p) => p.chat === chatOf(s)?.chat);
  return [...all.slice(at + 1), ...all.slice(0, at + 1)].find((p) => p.chat.state === 'you');
}

/**
 * What macOS calls the window. The remote chat may only show a picture of the window while it is that of its project, which
 * `windowOf()` in libs/core/src/screen/windowPicture.ts finds in here. On the wall, other projects would be in the picture.
 */
export function titleOf(s: DeskState): string {
  const project = projectOf(s);
  if (!project || s.layout === 'wall') return 'Antiphon';
  // A dash in it would make another part, which could be the name of another project.
  const page = (chatOf(s)?.chat.title ?? 'Antiphon').replace(/\s[—–-](?=\s)/g, '');
  return `${page} — ${project.name}`;
}
