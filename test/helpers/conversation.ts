import type { Answers, AskView, Question } from '@antiphon/shared/agents/common/asks';
import { agents } from '@antiphon/core/agents/index';
import { permissionRequest } from '@antiphon/core/agents/common/toolText';
import { Conversation } from '@antiphon/core/conversation';
import type { ShareTarget } from '@antiphon/core/screen/screenShare';

export const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** A window that can be "shared". */
export const WINDOW = { kind: 'window', id: 1, label: 'App: one', bounds: {} } as ShareTarget;

/**
 * A conversation whose Claude is a stand-in that only records what it is sent.
 * This is the one place where tests reach into private parts.
 */
export function fakeConversation() {
  const notifications: { message: string; always?: string; answer: (a: 'yes' | 'no') => void }[] = [];
  const conversation = new Conversation('/tmp', (message, _detail, always) => new Promise((answer) => notifications.push({ message, always, answer })), agents);
  const inside = conversation as any;
  const views: (AskView | undefined)[] = [];
  const info: string[] = [];
  const shared: (string | undefined)[] = [];
  const sent: { text: string; context?: string; picture?: { data: string }; pictures?: { data: string }[] }[] = [];
  conversation.on('ask', (a) => views.push(a));
  conversation.on('info', (t) => info.push(t));
  conversation.on('sharing', (l) => shared.push(l));
  inside.say = () => {};
  inside.listener.cancel = () => {};
  inside.session = {
    busy: false,
    sessionId: 'x',
    send: (text: string, context?: string, pictures?: { data: string }[]) => sent.push({ text, context, picture: pictures?.[0], ...(pictures && { pictures }) }),
    interrupt: async () => {},
    once() {},
    close() {},
    closeAndWait: async () => {},
  };
  // A new session would be a real agent. Tests about this put their own stand-in here.
  const real = agents[inside.config.agent as keyof typeof agents];
  inside.agents = {
    ...agents,
    [real.id]: {
      ...real,
      can: { ...real.can, compactAt: false },
      session: () => {
        throw new Error('a test tried to start a real agent');
      },
    },
  };

  /** What the next pictures of the shared window look like. */
  const screen = { type: 'picture', label: WINDOW.label, delay: 0, count: 0 };
  inside.share.share.capture = async (target: ShareTarget) => {
    const data = `PIC${++screen.count}`;
    await tick(screen.delay);
    return { type: screen.type, target, label: screen.label, picture: { mediaType: 'image/jpeg', data }, thumb: {}, error: 'x' };
  };

  return {
    conversation,
    notifications,
    views,
    info,
    shared,
    sent,
    screen,
    /** What the user is being asked now. */
    asked: () => views.at(-1),
    /** Claude asks to use a tool. The result is filled in once the user has answered. */
    permission(file: string, opts: { session?: unknown; signal?: AbortSignal; always?: string } = {}) {
      const result: { answer?: string; input?: Record<string, unknown> } = {};
      const signal = opts.signal ?? new AbortController().signal;
      void inside.asks.askPermission(opts.session ?? 1, permissionRequest('Edit', { file_path: file }, opts.always), signal).then((r: object) => Object.assign(result, r));
      return result;
    },
    /** Claude asks multiple-choice questions, each with the options Red and Blue. */
    questions(count: number) {
      const result: { done?: boolean; answers?: Answers } = {};
      const list: Question[] = Array.from({ length: count }, (_, i) => ({
        question: `Q${i}`,
        header: `H${i}`,
        options: [
          { label: 'Red', description: '' },
          { label: 'Blue', description: '' },
        ],
        multiSelect: false,
      }));
      void inside.asks.askQuestions(1, list, new AbortController().signal).then((answers?: Answers) => Object.assign(result, { done: true, answers }));
      return result;
    },
    /** The microphone heard this. `whileAsked`: it was said after the current question came up. */
    async speak(text: string, whileAsked = false) {
      if (whileAsked) inside.asks.recordingEnded();
      await inside.handleUtterance(text, true);
    },
    /** Takes the picture that is normally taken the moment you stop talking. */
    finishTalking() {
      inside.share.glance();
    },
    sessionClosed(session: unknown) {
      inside.asks.declineAll(session);
    },
  };
}
