import type * as http from 'node:http';

/** Where Tailscale shows something of this Mac, such as "my-mac.tail1234.ts.net:47610", and who is signed in there. */
export interface Where {
  host: string;
  login: string;
}

/** Why somebody isn't let in, with the number of HTTP for it. */
export interface NotYou {
  status: number;
  why: string;
}

/**
 * Whether a request that Tailscale passed on is from the user's own account: not from the open internet, nor from another person
 * in the same Tailscale network, nor from a page that made its name lead here. Undefined if it is. `device` = who asks, such as "Your phone".
 */
export function notYou({ headers }: Pick<http.IncomingMessage, 'headers'>, where: Where | undefined, device: string): NotYou | undefined {
  // Just opening, or just closing. The other side tries again.
  if (!where) return { status: 503, why: 'Antiphon is not there now' };
  if (headers.host?.toLowerCase() !== where.host) return { status: 421, why: 'This is not the address of this Mac' };
  if (headers['tailscale-funnel-request'] !== undefined) return { status: 403, why: 'Antiphon doesn’t answer the open internet' };
  const login = headers['tailscale-user-login'];
  if (!login) return { status: 403, why: 'Tailscale doesn’t say who this is' };
  if (plain(String(login)) !== where.login) return { status: 403, why: `${device} has to be signed in to Tailscale with the same account as your Mac` };
  return undefined;
}

/** Tailscale writes a name with other letters than those of English as "=?utf-8?q?…?=". */
function plain(header: string): string {
  const [, word] = /^=\?utf-8\?q\?(.*)\?=$/i.exec(header) ?? [];
  if (word === undefined) return header;
  return Buffer.from(
    word.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))),
    'latin1',
  ).toString('utf8');
}
