/** A phone or tablet that may use the chats of this Mac. */
export interface PhoneDevice {
  id: string;
  name: string;
  /** When it was added, and used last, in ms. */
  added: number;
  seen?: number;
  /** It may allow a single command. */
  mayAllow: boolean;
  /** It gets alerts. The user turns them on there. */
  alerts?: boolean;
}

/** What the Mac says about its door for phones. */
export interface PhoneView {
  on: boolean;
  /** Where the page is, such as "https://my-mac.tail1234.ts.net:47610/". */
  url?: string;
  /** It is on and phones can reach it: a window of this Mac answers. */
  ready: boolean;
  /** A code for one more phone counts now. */
  hasCode: boolean;
  /** Why it doesn't work, or could not be turned on, for the user. */
  problem?: string;
  /** A page of Tailscale where the user can solve that. */
  solve?: string;
  devices: PhoneDevice[];
}

/** For adding one more. The code is for one device, and only for a few minutes. */
export interface PhoneCode {
  code: string;
  /** The page with the code in it, for the picture. */
  url: string;
  /** In ms. */
  until: number;
}

export interface PhoneApi {
  'phone.read'(): PhoneView;
  /** Opens the door, with the help of Tailscale. */
  'phone.turn'(p: { on: boolean }): PhoneView;
  'phone.add'(): PhoneCode;
  /** The code counts no more. */
  'phone.cancel'(): void;
  'phone.allow'(p: { id: string; on: boolean }): void;
  'phone.remove'(p: { id: string }): void;
}
