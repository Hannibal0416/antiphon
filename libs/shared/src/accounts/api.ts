import type { Abilities, Account, AgentId, AgentModel } from '../agents/common/abilities';

/** An agent on the Accounts page, before it is known whether it can be used. */
export interface AgentCard {
  id: AgentId;
  name: string;
  can: Abilities;
  /** The user talks to this one. */
  current: boolean;
  install?: { line: string; url: string };
  /** `here`: VS Code asks for it, without a terminal. */
  signIn: { label: string; about: string; here?: boolean }[];
  shared: string;
}

export interface TestResult {
  /** The model that answered, if the agent said so. */
  model?: string;
  seconds: number;
}

export interface AccountsApi {
  'accounts.list'(): AgentCard[];
  /** Those that were signed in at the last check. */
  'accounts.signedIn'(): AgentId[];
  /** The models it offers. Takes a few seconds the first time, because it has to be started. */
  'accounts.models'(p: { id: AgentId }): AgentModel[];
  'accounts.check'(p: { id: AgentId }): Account;
  /** Opens a terminal that installs it. */
  'accounts.install'(p: { id: AgentId }): void;
  /** Opens a terminal in which the agent signs in by itself, or asks for a key; `way` is the index in `signIn`. */
  'accounts.signIn'(p: { id: AgentId; way: number }): void;
  /** Sends the agent a short message. Throws if it can't answer. */
  'accounts.test'(p: { id: AgentId }): TestResult;
  'accounts.use'(p: { id: AgentId }): void;
}
