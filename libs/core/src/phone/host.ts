import type { Host, Message } from '../host';

const textOf = (what: string | Message) => (typeof what === 'string' ? what : [what.text, what.detail].filter(Boolean).join('\n'));

/**
 * The app of a window while it does something for the user's phone. What it says goes to the phone. What it would ask, or
 * show on the Mac, isn't done: nobody may be there, and a phone may not choose files, sign in or change settings.
 */
export function phoneHost(mine: Host, say: (text: string, isError: boolean) => void): Host {
  const onMac = (what?: string) => say(`${what ? `${what}\n` : ''}That only works on your Mac.`, false);
  const nothing = async () => undefined;
  const asked = async (what: string) => (onMac(what), undefined);
  const refused = async () => onMac();
  const theirs: Partial<Host> = {
    showError: (text) => say(text, true),
    tell: async (tone, what) => (say(textOf(what), tone === 'error'), undefined),
    ask: (_, what) => asked(textOf(what)),
    askSecret: ({ title }) => asked(title),
    askText: (title) => asked(title),
    pick: (_, { title }) => asked(title),
    pickMany: (_, { title }) => asked(title),
    chooseFiles: ({ title }) => asked(title),
    progress: async (_, work) => work(new AbortController().signal),
    openFile: refused,
    showFolder: refused,
    showInFinder: refused,
    showChanges: refused,
    trash: refused,
    openOutside: async () => false,
    copy: () => {},
    runInTerminal: refused,
    typeInTerminal: () => onMac(),
    run: nothing,
    // Such as the model that was chosen: it counts for this chat, and what new chats begin with stays as it is.
    saveSetting: nothing,
  };
  return Object.assign(Object.create(mine) as Host, theirs);
}
