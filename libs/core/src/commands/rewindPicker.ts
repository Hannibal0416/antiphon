import type { Conversation } from '../conversation';
import { host, pickOne } from '../host';
import { rewindCode } from '../editor/rewind';
import { showHistory } from './sessionPicker';

export interface RewindPage {
  filesChanged(): void;
  /** Puts a message back into the input box, so it can be changed and sent again. */
  setInput(text: string): void;
  /** What the user writes meanwhile waits until this is done. */
  opening<T>(work: () => Promise<T>): Promise<T>;
}

/** Continues in a copy of the conversation. Resolves with the text of the message it ends before, if one was given. */
export async function fork(c: Conversation, beforeId?: string): Promise<string> {
  const text = await c.fork(beforeId);
  await showHistory(c);
  c.emit('info', 'This is a copy of the conversation. The original is in the conversation list.');
  return text;
}

/** Lets the user pick a message (unless given) and what to go back to: code, conversation or both. */
export async function pickRewind(c: Conversation, page: RewindPage, id?: string): Promise<void> {
  if (!c.agent.can.rewind) {
    void host().tell('info', `${c.agent.name} can't go back to an earlier message here.`);
    return;
  }
  const session = c.currentSessionId;
  const lines = session ? (await c.saved.history(session, c.workingDir, 1000)).filter((l) => l.role === 'user') : [];
  if (!lines.length) {
    void host().tell('info', 'There are no messages to go back to yet.');
    return;
  }
  const short = (text: string) => text.replace(/\s+/g, ' ').slice(0, 100);
  if (!id) {
    const picked = await pickOne(
      lines.reverse().map((l) => ({ label: short(l.text), id: l.id })),
      { title: 'Antiphon: go back to before which message?', placeHolder: 'Newest first' },
    );
    if (!picked) return;
    id = picked.id;
  }
  const line = lines.find((l) => l.id === id);
  const how = await pickOne(
    [
      { icon: 'discard', label: 'Rewind code', detail: `Put files ${c.agent.name} edited back to how they were before this message. Keeps the conversation.`, code: true, talk: false },
      { icon: 'repo-forked', label: 'Fork conversation', detail: 'Continue in a copy that ends before this message. Keeps your files, and the original conversation.', code: false, talk: true },
      { icon: 'history', label: 'Fork conversation and rewind code', detail: 'Both: as if this message was never sent. The original conversation is kept.', code: true, talk: true },
    ],
    { title: line ? `Before “${short(line.text)}”` : 'Go back to before this message' },
  );
  if (!how) return;
  if (how.code && !(await rewindCode(c, id, page.filesChanged))) return;
  if (how.talk) {
    page.setInput(await page.opening(() => fork(c, id)));
  }
}
