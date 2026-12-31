/** The names of this computer for itself. */
const OWN = /^(?:localhost|(?:[\w-]+\.)+localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])$/;

/**
 * Whether a program on this computer serves a page at this address, such as http://localhost:3000. Only these, and files, are
 * shown next to a chat: for a site of the web, a browser is better, because it protects the user.
 */
export const isOwn = ({ protocol, hostname }: { protocol: string; hostname: string }): boolean => /^https?:$/.test(protocol) && OWN.test(hostname);

/** Whether it is an HTML file of this computer, such as file:///Users/me/deck.html#/2. One with a host is on another computer. */
export const isPageFile = ({ protocol, hostname, pathname }: { protocol: string; hostname: string; pathname: string }): boolean => protocol === 'file:' && !hostname && /\.html?$/i.test(pathname);

/** The pages that were open in a project, and which of them was in front. */
export interface KeptPages {
  urls: string[];
  front: number;
}
