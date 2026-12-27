import type { TestContext } from 'node:test';
import { openHub } from './hub';

export const HOME_CHATS = [
  { id: 1, title: 'Fix the total', agent: 'claude', state: '', singer: 0 },
  { id: 4, title: '', agent: 'codex', state: 'you', singer: 2 },
];

/** Home in the look "Two choirs" or another one, with these chats. */
export async function openHome(t: TestContext, chats: object[], look = 'choirs') {
  const empty = { workflows: [], agents: [], projectDir: '', userDir: '' };
  const now = { chats, look };
  const p = await openHub('home', {
    'preferences.read': () => ({ look: now.look }) as any,
    'inbox.list': () => ({ connectors: [], events: [], workflows: [], assistants: [], repo: '' }) as any,
    'runs.list': () => [],
    'workflows.list': () => empty as any,
    'agents.list': () => empty as any,
    'assistants.list': () => [],
    'accounts.signedIn': () => ['claude'] as any,
    'chats.list': () => now.chats as any,
    'chats.show': () => {},
  });
  t.after(() => p.close());
  await p.settle(30);
  const changed = async (topic: 'chats' | 'preferences', next: Partial<typeof now>) => {
    Object.assign(now, next);
    p.post({ type: 'changed', topic });
    await p.settle(20);
  };
  return { p, changed, singers: () => p.all('.singers .c-singer').map((e) => e.getAttribute('aria-label')) };
}
